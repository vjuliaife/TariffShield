// k6 load test: Admin Oracle-Feed (issue #563)
//
// Endpoints covered:
// - GET /admin/oracle-feed             (read: paginated, dynamic WHERE on importer_id/from/to)
// - GET /admin/oracle-feed/export.csv  (read: unbounded CSV streaming export)
//
// Both require the `surety_admin` role (apps/api/src/routes/admin.ts). The
// export endpoint has no LIMIT — it streams the entire matching
// oracle_price_feed table — so it gets its own Trend and a looser target than
// the paginated read, which is bounded by per_page (max 200). A wide `from`
// date range is sent to both so the dynamic WHERE builder path is exercised.
//
// Targets (consistent with the rest of the suite — reads < 200ms, heavy paths < 500ms):
// - paginated read p95: < 200ms
// - CSV export p95:     < 500ms
// - error rate: < 0.1% at 50 VUs (duration 1m)
import http from 'k6/http';
import { check } from 'k6';
import { Trend } from 'k6/metrics';
import { BASE_URL, registerUser } from './lib/setup.js';

const getOracleFeedDuration = new Trend('get_admin_oracle_feed_duration');
const getOracleFeedExportDuration = new Trend('get_admin_oracle_feed_export_duration');

// Wide lower bound — matches essentially every row while still exercising the
// dynamic `created_at >= $1` WHERE branch (validates against
// OracleFeedQuerySchema's z.string().datetime({ offset: true })).
const WIDE_FROM = '2000-01-01T00:00:00Z';

export const options = {
  vus: 50,
  duration: '1m',
  thresholds: {
    get_admin_oracle_feed_duration: ['p(95)<200'],
    get_admin_oracle_feed_export_duration: ['p(95)<500'],
    http_req_duration: ['p(95)<500'],
    http_req_failed: ['rate<0.001'],
  },
};

export function setup() {
  const admin = registerUser('surety_admin');
  return { token: admin.token };
}

export default function (data) {
  const headers = { Authorization: `Bearer ${data.token}` };

  // 1. GET /admin/oracle-feed (paginated read path, target: p95 < 200ms)
  const feedRes = http.get(
    `${BASE_URL}/admin/oracle-feed?page=1&per_page=50&from=${encodeURIComponent(WIDE_FROM)}`,
    { headers, tags: { name: 'GET /admin/oracle-feed' } }
  );
  getOracleFeedDuration.add(feedRes.timings.duration);
  check(feedRes, {
    'oracle-feed status is 200': (r) => r.status === 200,
    'has data array': (r) => Array.isArray(r.json('data')),
    'has pagination': (r) => r.json('pagination') !== undefined,
  });

  // 2. GET /admin/oracle-feed/export.csv (unbounded streaming export, target: p95 < 500ms).
  // Returns text/csv, not JSON — assert on the streamed body's header row.
  const exportRes = http.get(
    `${BASE_URL}/admin/oracle-feed/export.csv?from=${encodeURIComponent(WIDE_FROM)}`,
    { headers, tags: { name: 'GET /admin/oracle-feed/export.csv' } }
  );
  getOracleFeedExportDuration.add(exportRes.timings.duration);
  check(exportRes, {
    'oracle-feed export status is 200': (r) => r.status === 200,
    'export body starts with CSV header': (r) => (r.body || '').startsWith('id,importer_id'),
  });
}
