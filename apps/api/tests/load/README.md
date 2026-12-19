# k6 Load Tests

Issue: #265

Load/benchmark suite covering the `apps/api` importer routes, establishing a
reproducible performance baseline.

## Prerequisites

- [k6](https://k6.io/docs/get-started/installation/) installed locally (or use the `grafana/k6` Docker image).
- The API running and reachable (`npm run dev:api` from the repo root, or a deployed staging environment).
- A seeded database — each script's `setup()` signs up a fresh importer and
  registers it on-chain (real Stellar testnet calls), so no separate seed
  step is required to _run_ the scripts, but see the KYC note below for the
  deposit script specifically.

## Endpoints covered

| Script                   | Route                             | p95 target | Error rate target |
| ------------------------ | --------------------------------- | ---------- | ----------------- |
| `get-importers.js`       | `GET /importers`                  | < 200ms    | < 0.1%            |
| `get-importer-detail.js` | `GET /importers/:id`              | < 150ms    | < 0.1%            |
| `post-deposit.js`        | `POST /importers/:id/deposit`     | < 500ms    | < 0.1%            |
| `post-withdraw.js`       | `POST /importers/:id/withdraw`    | < 500ms    | < 0.1%            |
| `post-auto-top-up.js`    | `POST /importers/:id/auto-top-up` | < 500ms    | < 0.1%            |
| `post-erasure-request.js`| `POST /account/erasure-request`, `GET /account/erasure-request/:requestId` | write < 500ms, read < 200ms | < 0.1% |
| `post-accept-tos.js`     | `GET /account/tos-history`, `POST /account/accept-tos` | read < 200ms, write < 500ms | < 0.1% |
| `get-compliance-dashboard.js` | `GET /compliance/dashboard` (+ `DELETE /compliance/dashboard/cache`) | miss < 500ms, hit < 200ms | < 0.1% |
| `get-compliance-flags.js`     | `GET /compliance/flags`, `POST /compliance/flags/:id/status` | read < 200ms, write < 500ms | < 0.1% |
| `post-kyc-document.js`        | `POST /importers/:id/kyc`, `POST /importers/:id/kyc/:docId/review`, `GET /importers/:id/kyc` | write < 500ms, read < 200ms | < 0.1% |
| `get-admin-oracle-feed.js`    | `GET /admin/oracle-feed`, `GET /admin/oracle-feed/export.csv` | read < 200ms, export < 500ms | < 0.1% |
| `get-admin-oracle-alerts.js`  | `GET /admin/oracle-alerts`, `PATCH /admin/oracle-alerts/:id/acknowledge` | read < 200ms, write < 500ms | < 0.1% |

All targets are measured at 50 concurrent virtual users (`vus: 50`) over a
1-minute run. Each script's `thresholds` block enforces these targets
directly — k6 exits with a non-zero status code if a threshold is breached,
which is what makes this suitable as a CI gate.

Note: the issue that requested this suite referred to a `POST
/admin/auto-top-up` route. No such route exists in this codebase — the real
route is `POST /importers/:id/auto-top-up` (see
`apps/api/src/routes/importers.ts`), and that's what `post-auto-top-up.js`
targets.

## Concurrent deposit_collateral investigation (#1089)

`post-deposit-concurrency.js` is a separate script, not part of the
`npm run benchmark` suite above. Instead of hitting one importer at constant
load, it registers a fresh importer per virtual user and ramps concurrency
from 1 to 100 VUs in stages, so it exercises `deposit_collateral` submitted
concurrently across many distinct on-chain accounts — the scenario
investigated in
[`docs/investigations/deposit-collateral-throughput.md`](../../../../docs/investigations/deposit-collateral-throughput.md).
Run it directly:

```bash
API_BASE_URL=http://localhost:3002 k6 run tests/load/post-deposit-concurrency.js
```

## Compliance dashboard cache profiles (#561)

`get-compliance-dashboard.js` covers both latency profiles of `GET
/compliance/dashboard`, whose result is served from a 5-minute in-memory cache
keyed by surety_admin id (`apps/api/src/routes/compliance.ts`). A cache miss
re-runs all 8 aggregate sub-queries in `Promise.all`; a hit is an in-memory
`Map` lookup. Each iteration calls `DELETE /compliance/dashboard/cache` to
force a miss, then issues two reads — the first bucketed into
`get_compliance_dashboard_miss_duration` (X-Cache: MISS) and the second into
`get_compliance_dashboard_hit_duration` (X-Cache: HIT) — so both profiles are
measured separately under concurrent load and gated by their own thresholds.

`get-compliance-flags.js` covers `GET /compliance/flags` (read) and `POST
/compliance/flags/:id/status` (write). A freshly-registered surety_admin owns
no flags, so the write path returns `404` (accepted as a non-error response,
like `post-deposit.js`'s KYC-gated `403`) unless the environment is seeded with
a flag for the load-test admin or `COMPLIANCE_FLAG_ID=<uuid>` is set.

## KYC document upload and review (#562)

`post-kyc-document.js` covers the KYC Document Upload and Review route
(`apps/api/src/routes/kyc.ts`): `POST /importers/:id/kyc` (write — runs
`encryptFieldToJson` on the generated S3 key per upload), `POST
/importers/:id/kyc/:docId/review` (write — `surety_admin` approval, which
re-aggregates the importer's `kyc_status` across all of its documents via
`BOOL_OR`), and `GET /importers/:id/kyc` (read — document listing). The
upload uses a minimal valid `%PDF-` payload so it passes the route's inline
magic-byte scan; each iteration uploads then reviews the same document and
finally lists the importer's documents. See
`docs/investigations/kyc-document-upload-resource-cost.md` for the upload
pipeline cost breakdown (virus scan dominates at 52%, base64 decode 22%, S3
18%, field encryption 2%).

## Admin oracle-feed and oracle-alerts (#563)

Two scripts cover the Admin Oracle-Feed and Oracle-Alerts routes
(`apps/api/src/routes/admin.ts`); both require the `surety_admin` role.

`get-admin-oracle-feed.js` covers `GET /admin/oracle-feed` (paginated read
with the dynamic `WHERE` builder over `importer_id`/`from`/`to`) and `GET
/admin/oracle-feed/export.csv`. The export has no `LIMIT` — it streams the
entire matching `oracle_price_feed` table to the response — so it gets a
dedicated `Trend` and a looser `< 500ms` target than the bounded paginated
read (`< 200ms`). Both requests send a wide `from` date range to exercise the
dynamic filter branch.

`get-admin-oracle-alerts.js` covers `GET /admin/oracle-alerts` (paginated
read: full `COUNT(*)` plus a `LIMIT`/`OFFSET` page) and `PATCH
/admin/oracle-alerts/:id/acknowledge` (write: single `UPDATE ... RETURNING`).
An unseeded environment has no `oracle_alerts` rows, so the acknowledge write
returns `404` (accepted as a non-error response, like `post-deposit.js`'s
KYC-gated `403`) unless the environment is seeded with an alert or
`ORACLE_ALERT_ID=<uuid>` is set.

## Running

```bash
# from apps/api/
npm run benchmark

# or target a different environment
API_BASE_URL=https://staging.tariffshield.example npm run benchmark

# or run a single script directly
API_BASE_URL=http://localhost:3002 k6 run tests/load/get-importers.js
```

`npm run benchmark` runs all benchmark scripts sequentially and writes a JSON
summary per script to `tests/load/results/` (gitignored). It exits non-zero
if any script's thresholds failed.

## Known limitation: KYC-gated deposit

`POST /importers/:id/deposit` returns `403` until the importer's
`kyc_status` is `'approved'`, which requires a document-upload +
`surety_admin` review flow (`apps/api/src/routes/kyc.ts`) that this
suite's `setup()` does not automate. `post-deposit.js` accepts both `202`
(job enqueued) and `403` (KYC gate) as non-error responses so the
benchmark still measures real endpoint latency/error-rate under load; to
exercise the actual deposit-success path, seed an approved importer in
your staging environment first (via the KYC review flow, or a direct
`UPDATE importers SET kyc_status = 'approved'` in a non-production DB) and
point a script at that importer's id instead of registering a fresh one.

## Baseline numbers

This suite establishes the _harness_ and the _targets_ (documented above,
matching the issue's acceptance criteria). Actual baseline p95/error-rate
numbers need to be captured by running it against a real staging
deployment — that requires a live Postgres + Redis + Stellar-testnet-backed
API instance, which isn't available in the environment this suite was
authored in. The CI workflow (`.github/workflows/benchmark.yml`) runs this
suite on every PR against a seeded staging DB and posts the results as a PR
comment, which is where ongoing baseline numbers should be tracked from.
