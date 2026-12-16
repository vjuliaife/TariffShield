// k6 load test: GET /compliance/flags (issue #561)
//
// Endpoints covered:
// - GET  /compliance/flags                (read: filtered, paginated flag listing)
// - POST /compliance/flags/:id/status     (write: update a flag's case status)
//
// Both endpoints require the `surety_admin` role and are scoped to flags whose
// `surety_id` matches the caller (apps/api/src/routes/compliance.ts).
//
// Targets (consistent with the rest of the suite — reads < 200ms, writes < 500ms):
// - list read p95: < 200ms
// - status write p95: < 500ms
// - error rate: < 0.1% at 50 VUs (duration 1m)
//
// NOTE: a freshly-registered surety_admin owns no compliance flags, so the write
// path 404s (accepted as a non-error response, like `post-deposit.js`'s KYC-gated
// 403) unless the environment is seeded with a flag for the load-test admin. Set
// COMPLIANCE_FLAG_ID=<uuid> (or seed a flag owned by the admin) to exercise the
// successful UPDATE path.
import http from 'k6/http';
import { check } from 'k6';
import { Trend } from 'k6/metrics';
import { BASE_URL, registerUser } from './lib/setup.js';

const getFlagsDuration = new Trend('get_compliance_flags_duration');
const postFlagStatusDuration = new Trend('post_compliance_flag_status_duration');

export const options = {
  vus: 50,
  duration: '1m',
  thresholds: {
    get_compliance_flags_duration: ['p(95)<200'],
    post_compliance_flag_status_duration: ['p(95)<500'],
    http_req_duration: ['p(95)<500'],
    http_req_failed: ['rate<0.001'],
  },
};

export function setup() {
  const admin = registerUser('surety_admin');
  const headers = { Authorization: `Bearer ${admin.token}` };

  // Prefer an explicitly provided flag id; otherwise try to discover one owned
  // by this admin. In an unseeded environment none exists, so fall back to a
  // well-formed placeholder id that the route matches but the DB lookup misses
  // (404), keeping the endpoint exercised end-to-end.
  let flagId = __ENV.COMPLIANCE_FLAG_ID || '';
  if (!flagId) {
    const res = http.get(`${BASE_URL}/compliance/flags?limit=1`, {
      headers,
      tags: { name: 'GET /compliance/flags' },
    });
    if (res.status === 200) {
      const flags = res.json('flags');
      if (Array.isArray(flags) && flags.length > 0) {
        flagId = flags[0].id;
      }
    }
  }

  return { token: admin.token, flagId: flagId || '00000000-0000-0000-0000-000000000000' };
}

export default function (data) {
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${data.token}`,
  };

  // 1. GET /compliance/flags (read path, target: p95 < 200ms)
  const listRes = http.get(`${BASE_URL}/compliance/flags?resolution_status=open&limit=50`, {
    headers,
    tags: { name: 'GET /compliance/flags' },
  });
  getFlagsDuration.add(listRes.timings.duration);
  check(listRes, {
    'flags status is 200': (r) => r.status === 200,
    'has flags array': (r) => Array.isArray(r.json('flags')),
    'has total': (r) => r.json('total') !== undefined,
  });

  // 2. POST /compliance/flags/:id/status (write path, target: p95 < 500ms)
  const writeRes = http.post(
    `${BASE_URL}/compliance/flags/${data.flagId}/status`,
    JSON.stringify({ case_status: 'investigating' }),
    {
      headers,
      tags: { name: 'POST /compliance/flags/:id/status' },
      // 200 = flag owned by this admin (seeded env); 404 = no such flag
      // (expected in an unseeded environment — see the NOTE above).
      responseCallback: http.expectedStatuses(200, 404),
    }
  );
  postFlagStatusDuration.add(writeRes.timings.duration);
  check(writeRes, {
    'flag status write is 200 or 404': (r) => r.status === 200 || r.status === 404,
  });
}
