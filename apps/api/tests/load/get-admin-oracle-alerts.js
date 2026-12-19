// k6 load test: Admin Oracle-Alerts (issue #563)
//
// Endpoints covered:
// - GET   /admin/oracle-alerts                    (read: paginated alert listing)
// - PATCH /admin/oracle-alerts/:id/acknowledge    (write: acknowledge an alert)
//
// Both require the `surety_admin` role (checked inline in
// apps/api/src/routes/admin.ts). The listing does a full COUNT(*) plus a
// LIMIT/OFFSET page; the acknowledge path is a single UPDATE ... RETURNING.
//
// Targets (consistent with the rest of the suite — reads < 200ms, writes < 500ms):
// - list read p95:      < 200ms
// - acknowledge write p95: < 500ms
// - error rate: < 0.1% at 50 VUs (duration 1m)
//
// NOTE: an unseeded environment has no oracle_alerts rows, so the acknowledge
// write returns 404 (accepted as a non-error response, like `post-deposit.js`'s
// KYC-gated 403) while the endpoint is still exercised end-to-end. Set
// ORACLE_ALERT_ID=<uuid> (or seed an alert) to hit the successful UPDATE path.
import http from 'k6/http';
import { check } from 'k6';
import { Trend } from 'k6/metrics';
import { BASE_URL, registerUser } from './lib/setup.js';

const getOracleAlertsDuration = new Trend('get_admin_oracle_alerts_duration');
const patchOracleAlertDuration = new Trend('patch_admin_oracle_alert_acknowledge_duration');

export const options = {
  vus: 50,
  duration: '1m',
  thresholds: {
    get_admin_oracle_alerts_duration: ['p(95)<200'],
    patch_admin_oracle_alert_acknowledge_duration: ['p(95)<500'],
    http_req_duration: ['p(95)<500'],
    http_req_failed: ['rate<0.001'],
  },
};

export function setup() {
  const admin = registerUser('surety_admin');
  const headers = { Authorization: `Bearer ${admin.token}` };

  // Prefer an explicitly provided alert id; otherwise try to discover one. In an
  // unseeded environment none exists, so fall back to a well-formed placeholder
  // id that the route matches but the DB lookup misses (404).
  let alertId = __ENV.ORACLE_ALERT_ID || '';
  if (!alertId) {
    const res = http.get(`${BASE_URL}/admin/oracle-alerts?limit=1`, {
      headers,
      tags: { name: 'GET /admin/oracle-alerts' },
    });
    if (res.status === 200) {
      const alerts = res.json('alerts');
      if (Array.isArray(alerts) && alerts.length > 0) {
        alertId = alerts[0].id;
      }
    }
  }

  return { token: admin.token, alertId: alertId || '00000000-0000-0000-0000-000000000000' };
}

export default function (data) {
  const headers = {
    Authorization: `Bearer ${data.token}`,
  };

  // 1. GET /admin/oracle-alerts (read path, target: p95 < 200ms)
  const listRes = http.get(`${BASE_URL}/admin/oracle-alerts?limit=50&offset=0`, {
    headers,
    tags: { name: 'GET /admin/oracle-alerts' },
  });
  getOracleAlertsDuration.add(listRes.timings.duration);
  check(listRes, {
    'oracle-alerts status is 200': (r) => r.status === 200,
    'has alerts array': (r) => Array.isArray(r.json('alerts')),
    'has total': (r) => r.json('total') !== undefined,
  });

  // 2. PATCH /admin/oracle-alerts/:id/acknowledge (write path, target: p95 < 500ms)
  const ackRes = http.patch(
    `${BASE_URL}/admin/oracle-alerts/${data.alertId}/acknowledge`,
    null,
    {
      headers,
      tags: { name: 'PATCH /admin/oracle-alerts/:id/acknowledge' },
      // 200 = alert exists (seeded env); 404 = no such alert (expected in an
      // unseeded environment — see the NOTE above).
      responseCallback: http.expectedStatuses(200, 404),
    }
  );
  patchOracleAlertDuration.add(ackRes.timings.duration);
  check(ackRes, {
    'oracle-alert acknowledge is 200 or 404': (r) => r.status === 200 || r.status === 404,
  });
}
