// k6 load test: Bond Signature send / status / webhook (issue #564)
//
// Endpoints covered (apps/api/src/routes/bond-signatures.ts):
// - POST /api/bonds/:id/send-for-signature  (write — create DocuSign envelope)
// - GET  /api/bonds/:id/signature-status    (read  — poll envelope status)
// - POST /bonds/bonds/docusign-webhook      (write — DocuSign Connect receiver)
//
// Target:
// - p95 latency: < 500ms for the write paths (send + webhook), < 200ms for the
//   read path (status polling)
// - error rate: < 0.1% at 50 VUs (duration 1m)
//
// NOTE ON PATHS: bondSignaturesRouter is mounted at `/api` (index.ts:367) and
// bondWebhookRouter at `/bonds` (index.ts:366), while the webhook router itself
// declares the route `/bonds/docusign-webhook` (bond-signatures.ts:168). The
// webhook is therefore served at the doubled path `/bonds/bonds/docusign-webhook`
// — see the "Mount path" bullet under Known gaps in
// docs/api/bond-signatures.md. The hook is unauthenticated and, with
// DOCUSIGN_WEBHOOK_HMAC_KEY unset (as in CI), always answers 200
// `{ received: true }` for a well-formed body.
//
// NOTE ON PRECONDITIONS: send-for-signature and signature-status key off a
// `bond_records.id`, and no API creates or returns one (POST /importers creates
// a bond_records row but returns only the importer id). setup() registers a
// fresh surety_admin for auth, so both endpoints 404 unless BOND_RECORD_ID is
// set to a seeded bond_records id. Both 404 (missing bond) and the semantic
// responses are accepted as non-error so the benchmark still measures real
// latency under load — mirroring the KYC-gated deposit script. The webhook
// path is fully exercised regardless.
import http from 'k6/http';
import { check } from 'k6';
import { Trend } from 'k6/metrics';
import { BASE_URL, registerUser } from './lib/setup.js';

// Seeded bond_records.id to exercise the 200/201 paths; defaults to an
// all-zero UUID (valid format, always absent) so the route runs its lookup.
const BOND_RECORD_ID = __ENV.BOND_RECORD_ID || '00000000-0000-0000-0000-000000000000';

const bondSignatureSendDuration = new Trend('bond_signature_send_duration');
const bondSignatureStatusDuration = new Trend('bond_signature_status_duration');
const docusignWebhookDuration = new Trend('docusign_webhook_duration');

export const options = {
  vus: 50,
  duration: '1m',
  thresholds: {
    bond_signature_send_duration: ['p(95)<500'],
    bond_signature_status_duration: ['p(95)<200'],
    docusign_webhook_duration: ['p(95)<500'],
    http_req_duration: ['p(95)<500'],
    http_req_failed: ['rate<0.001'],
  },
};

export function setup() {
  const { token } = registerUser('surety_admin');
  return { token };
}

export default function (data) {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${data.token}` };

  // 1. POST /api/bonds/:id/send-for-signature (write path, target: p95 < 500ms)
  const sendRes = http.post(
    `${BASE_URL}/api/bonds/${BOND_RECORD_ID}/send-for-signature`,
    JSON.stringify({}),
    {
      headers,
      tags: { name: 'POST /api/bonds/:id/send-for-signature' },
      // 201 = envelope created; 404 = bond not seeded; 409 = already completed.
      responseCallback: http.expectedStatuses(201, 404, 409),
    }
  );
  bondSignatureSendDuration.add(sendRes.timings.duration);
  check(sendRes, {
    'send status is 201, 404 or 409': (r) => [201, 404, 409].includes(r.status),
  });

  // 2. GET /api/bonds/:id/signature-status (read path, target: p95 < 200ms)
  const statusRes = http.get(`${BASE_URL}/api/bonds/${BOND_RECORD_ID}/signature-status`, {
    headers,
    tags: { name: 'GET /api/bonds/:id/signature-status' },
    responseCallback: http.expectedStatuses(200, 404),
  });
  bondSignatureStatusDuration.add(statusRes.timings.duration);
  check(statusRes, {
    'status is 200 or 404': (r) => r.status === 200 || r.status === 404,
  });

  // 3. POST /bonds/bonds/docusign-webhook (write path, target: p95 < 500ms)
  //    HMAC-verified in production; the doc/JSON cost is what's benchmarked
  //    here under a Connect retry-burst pattern.
  const webhookRes = http.post(
    `${BASE_URL}/bonds/bonds/docusign-webhook`,
    JSON.stringify({
      envelopeId: 'STUB-ENV-k6-loadtest',
      status: 'completed',
    }),
    {
      headers: { 'Content-Type': 'application/json' },
      tags: { name: 'POST /bonds/bonds/docusign-webhook' },
      responseCallback: http.expectedStatuses(200),
    }
  );
  docusignWebhookDuration.add(webhookRes.timings.duration);
  check(webhookRes, {
    'webhook status is 200': (r) => r.status === 200,
    'webhook ack received': (r) => r.json('received') === true,
  });
}
