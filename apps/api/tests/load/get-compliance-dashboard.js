// k6 load test: GET /compliance/dashboard (issue #561)
//
// Endpoints covered:
// - GET    /compliance/dashboard        (read: 8-way parallel aggregate query set)
// - DELETE /compliance/dashboard/cache  (cache invalidation, used to force a miss)
//
// The dashboard is served from a 5-minute in-memory cache keyed by surety_admin
// id (apps/api/src/routes/compliance.ts). A cache MISS re-runs all 8 aggregate
// sub-queries in Promise.all, so miss and hit latency profiles differ sharply.
// This script measures both under concurrent load: each iteration invalidates the
// cache and then issues two reads, so the first read is a cold-cache MISS and the
// second is a warm-cache HIT. Duration is bucketed by the response's X-Cache
// header into separate trends, each with its own threshold.
//
// Targets (consistent with the rest of the suite — reads < 200ms, heavy/write
// paths < 500ms):
// - cold-cache MISS p95: < 500ms
// - warm-cache HIT  p95: < 200ms
// - error rate: < 0.1% at 50 VUs (duration 1m)
import http from 'k6/http';
import { check } from 'k6';
import { Trend } from 'k6/metrics';
import { BASE_URL, registerUser } from './lib/setup.js';

const dashboardMissDuration = new Trend('get_compliance_dashboard_miss_duration');
const dashboardHitDuration = new Trend('get_compliance_dashboard_hit_duration');

export const options = {
  vus: 50,
  duration: '1m',
  thresholds: {
    get_compliance_dashboard_miss_duration: ['p(95)<500'],
    get_compliance_dashboard_hit_duration: ['p(95)<200'],
    http_req_duration: ['p(95)<500'],
    http_req_failed: ['rate<0.001'],
  },
};

export function setup() {
  const admin = registerUser('surety_admin');
  return { token: admin.token };
}

// k6 lowercases response header names; check the canonical casing and the
// lowercased fallback so the helper is robust across k6 versions.
function cacheState(res) {
  return res.headers['X-Cache'] || res.headers['x-cache'];
}

export default function (data) {
  const headers = { Authorization: `Bearer ${data.token}` };

  // Force a cold cache so the next read exercises the 8-query MISS path.
  http.del(`${BASE_URL}/compliance/dashboard/cache`, null, {
    headers,
    tags: { name: 'DELETE /compliance/dashboard/cache' },
  });

  // 1st read — expected cache MISS (cold path).
  const missRes = http.get(`${BASE_URL}/compliance/dashboard`, {
    headers,
    tags: { name: 'GET /compliance/dashboard' },
  });
  if (cacheState(missRes) === 'MISS') {
    dashboardMissDuration.add(missRes.timings.duration);
  }
  check(missRes, {
    'dashboard status is 200': (r) => r.status === 200,
    'has kycByStatus': (r) => r.json('kycByStatus') !== undefined,
    'X-Cache header reported': (r) => cacheState(r) === 'HIT' || cacheState(r) === 'MISS',
  });

  // 2nd read — expected cache HIT (warm path).
  const hitRes = http.get(`${BASE_URL}/compliance/dashboard`, {
    headers,
    tags: { name: 'GET /compliance/dashboard' },
  });
  if (cacheState(hitRes) === 'HIT') {
    dashboardHitDuration.add(hitRes.timings.duration);
  }
  check(hitRes, {
    'dashboard status is 200 (warm)': (r) => r.status === 200,
    'X-Cache header reported (warm)': (r) => cacheState(r) === 'HIT' || cacheState(r) === 'MISS',
  });
}
