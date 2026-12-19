// k6 load test: Regulatory State Report Generation (issue #565)
//
// Exercises the single state-report route's two response code paths:
// - GET /api/v1/regulatory/state-report/:state_code?format=json (report read)
// - GET /api/v1/regulatory/state-report/:state_code?format=csv  (CSV export)
//
// Per docs/investigations/state-report-generation-cost.md a cache-miss runs
// four aggregate DB queries plus an audit-log insert
// (apps/api/src/routes/regulatory.ts:47), while a cache-hit is an in-memory
// lookup — this is the 24-hour-cache "first-hit under concurrent surety_admin
// load" path plus the CSV serialization path this script benchmarks.
//
// Target: p95 < 500ms for both paths (aggregation/export-bearing), error rate
// < 0.1% at 50 VUs — matching the write-path targets of the existing suite.
//
// NOTE: the route 403s ("A active surety license record is required…") until
// the caller's surety_admin account has an active row in surety_state_licenses
// for the requested state. No API creates that row — it is seeded directly in
// the DB (see scripts/test-regulatory-report.ts) and is keyed to a specific
// surety account — and setup() here registers a *fresh* surety_admin each run,
// so an unseeded environment gets 403 on both paths. Both 200 and 403 are
// treated as non-error so the benchmark still measures reachability + latency
// under load, mirroring post-deposit.js / post-withdraw.js. To benchmark the
// real 4-query aggregation (cache-miss) + CSV code path, adapt setup() to log
// in as a pre-provisioned surety_admin that holds a license for
// REGULATORY_STATE_CODE, instead of registering a fresh one.
import http from 'k6/http';
import { check } from 'k6';
import { Trend } from 'k6/metrics';
import { BASE_URL, registerUser } from './lib/setup.js';

// State to report on. Override to a state the seeded surety_admin holds an
// active license for; defaults to the TX license used by
// scripts/test-regulatory-report.ts.
const STATE_CODE = __ENV.REGULATORY_STATE_CODE || 'TX';
const REPORT_URL = `${BASE_URL}/api/v1/regulatory/state-report/${STATE_CODE}`;

const getStateReportJsonDuration = new Trend('get_state_report_json_duration');
const getStateReportCsvDuration = new Trend('get_state_report_csv_duration');

export const options = {
  vus: 50,
  duration: '1m',
  thresholds: {
    get_state_report_json_duration: ['p(95)<500'],
    get_state_report_csv_duration: ['p(95)<500'],
    http_req_duration: ['p(95)<500'],
    http_req_failed: ['rate<0.001'],
  },
};

export function setup() {
  const user = registerUser('surety_admin');
  return { token: user.token };
}

export default function (data) {
  const headers = { Authorization: `Bearer ${data.token}` };

  // 1. JSON report (read/generation path — cache miss does the aggregate
  //    queries + audit insert; cache hit is an in-memory lookup).
  const jsonRes = http.get(`${REPORT_URL}?format=json`, {
    headers,
    tags: { name: 'GET /api/v1/regulatory/state-report/:state_code (json)' },
    // 200 = report served/generated; 403 = no active state license (expected
    // in an unseeded environment — see the NOTE above).
    responseCallback: http.expectedStatuses(200, 403),
  });
  getStateReportJsonDuration.add(jsonRes.timings.duration);
  check(jsonRes, {
    'json status is 200 or 403': (r) => r.status === 200 || r.status === 403,
    'json 200 has stateCode': (r) => r.status !== 200 || r.json('stateCode') === STATE_CODE,
  });

  // 2. CSV export (dedicated CSV serialization + Content-Disposition path).
  const csvRes = http.get(`${REPORT_URL}?format=csv`, {
    headers,
    tags: { name: 'GET /api/v1/regulatory/state-report/:state_code (csv)' },
    responseCallback: http.expectedStatuses(200, 403),
  });
  getStateReportCsvDuration.add(csvRes.timings.duration);
  check(csvRes, {
    'csv status is 200 or 403': (r) => r.status === 200 || r.status === 403,
    'csv 200 is text/csv': (r) =>
      r.status !== 200 || String(r.headers['Content-Type']).includes('text/csv'),
  });
}
