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
| `get-regulatory-state-report.js` | `GET /api/v1/regulatory/state-report/:state_code` (json + csv) | < 500ms | < 0.1% |
| `bond-signatures.js`     | `POST /api/bonds/:id/send-for-signature`, `GET /api/bonds/:id/signature-status`, `POST /bonds/bonds/docusign-webhook` | write < 500ms, read < 200ms | < 0.1% |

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

## Known limitation: license-gated state report

`GET /api/v1/regulatory/state-report/:state_code` returns `403` until the
caller's `surety_admin` account has an active row in `surety_state_licenses`
for the requested state (`apps/api/src/routes/regulatory.ts`). No API creates
that row — it is seeded directly in the DB (see
`scripts/test-regulatory-report.ts`) and is keyed to a specific surety
account. `get-regulatory-state-report.js` registers a fresh `surety_admin` in
`setup()`, so an unseeded environment gets `403` on both the json and csv
paths. The script accepts both `200` (report served/generated) and `403`
(license gate) as non-error responses so the benchmark still measures
reachability and latency under load; to exercise the real four-query
aggregation (cache-miss) + audit-insert + CSV paths, adapt `setup()` to log in
as a pre-provisioned `surety_admin` that holds a license for the state under
test (`REGULATORY_STATE_CODE`, defaults to `TX`) instead of registering a
fresh one.

## Known limitation: bond signature paths and preconditions

`bond-signatures.js` covers the three Bond Signature endpoints in
`apps/api/src/routes/bond-signatures.ts`. Two quirks to be aware of:

- **Mount path.** `bondSignaturesRouter` is mounted at `/api` (`index.ts:367`),
  so send/status resolve at `/api/bonds/:id/...`. `bondWebhookRouter` is
  mounted at `/bonds` (`index.ts:366`) while the router declares the route
  `/bonds/docusign-webhook` (`bond-signatures.ts:168`), so the webhook is
  actually served at the doubled path `/bonds/bonds/docusign-webhook` — see the
  "Mount path" bullet under Known gaps in `docs/api/bond-signatures.md`. The
  script targets the served path so the handler is genuinely exercised. The
  hook is unauthenticated and returns `200` for a well-formed body.
- **Bond precondition.** `send-for-signature` and `signature-status` key off a
  `bond_records.id`, and no API creates or returns one (`POST /importers`
  creates a `bond_records` row but returns only the importer id). `setup()`
  registers a fresh `surety_admin`, so both endpoints `404` unless
  `BOND_RECORD_ID` is set to a seeded `bond_records` id. To exercise the
  `200`/`201` paths, seed a bond (`INSERT INTO bond_records ...`) and run with
  `BOND_RECORD_ID=<uuid>`; the script accepts the `404`/`409` gates as
  non-error responses so the benchmark still measures real latency under load.

## Baseline numbers

This suite establishes the _harness_ and the _targets_ (documented above,
matching the issue's acceptance criteria). Actual baseline p95/error-rate
numbers need to be captured by running it against a real staging
deployment — that requires a live Postgres + Redis + Stellar-testnet-backed
API instance, which isn't available in the environment this suite was
authored in. The CI workflow (`.github/workflows/benchmark.yml`) runs this
suite on every PR against a seeded staging DB and posts the results as a PR
comment, which is where ongoing baseline numbers should be tracked from.
