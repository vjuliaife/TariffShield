// k6 load test: KYC Document Upload and Review (issue #562)
//
// Endpoints covered:
// - POST  /importers/:id/kyc                  (write: upload a KYC document)
// - POST  /importers/:id/kyc/:docId/review    (write: surety_admin approve/reject)
// - GET   /importers/:id/kyc                  (read:  list an importer's documents)
//
// The upload path runs `encryptFieldToJson` on every S3 key (apps/api/src/routes/kyc.ts)
// and the review path re-aggregates `kyc_status` across all of the importer's
// documents (BOOL_OR over `review_status`), neither of which had a measured
// baseline before this script (see docs/investigations/kyc-document-upload-resource-cost.md).
//
// Targets (consistent with the rest of the suite — reads < 200ms, writes < 500ms):
// - upload  write p95: < 500ms
// - review  write p95: < 500ms
// - list    read  p95: < 200ms
// - error rate: < 0.1% at 50 VUs (duration 1m)
import http from 'k6/http';
import { check } from 'k6';
import { Trend } from 'k6/metrics';
import encoding from 'k6/encoding';
import { BASE_URL, registerTestImporter, registerUser } from './lib/setup.js';

const postKycUploadDuration = new Trend('post_kyc_document_duration');
const postKycReviewDuration = new Trend('post_kyc_document_review_duration');
const getKycDocumentsDuration = new Trend('get_kyc_documents_duration');

// Minimal payload whose leading bytes match the `%PDF-` signature the upload
// route's inline scanner validates against the declared mimeType (a buffer that
// fails the magic-byte check is stored but flagged `virus-scan-pending`).
const PDF_BASE64 = encoding.b64encode('%PDF-1.4\n' + 'k6'.repeat(1024) + '\n%%EOF');

export const options = {
  vus: 50,
  duration: '1m',
  thresholds: {
    post_kyc_document_duration: ['p(95)<500'],
    post_kyc_document_review_duration: ['p(95)<500'],
    get_kyc_documents_duration: ['p(95)<200'],
    http_req_duration: ['p(95)<500'],
    http_req_failed: ['rate<0.001'],
  },
};

export function setup() {
  // Upload/list require the importer's own token; review requires surety_admin.
  const importer = registerTestImporter();
  const admin = registerUser('surety_admin');
  return { importerToken: importer.token, importerId: importer.importerId, adminToken: admin.token };
}

export default function (data) {
  const importerHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${data.importerToken}`,
  };
  const adminHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${data.adminToken}`,
  };

  // 1. POST /importers/:id/kyc (upload write path, target: p95 < 500ms).
  const uploadRes = http.post(
    `${BASE_URL}/importers/${data.importerId}/kyc`,
    JSON.stringify({
      documentType: 'articles_of_incorporation',
      fileBase64: PDF_BASE64,
      mimeType: 'application/pdf',
      fileName: 'k6-load-test.pdf',
    }),
    { headers: importerHeaders, tags: { name: 'POST /importers/:id/kyc' } }
  );
  postKycUploadDuration.add(uploadRes.timings.duration);
  check(uploadRes, {
    'kyc upload is 201': (r) => r.status === 201,
    'upload returns document': (r) => !!r.json('document.id'),
  });

  // 2. POST /importers/:id/kyc/:docId/review (review write path, target: p95 < 500ms).
  // Reviews the document this iteration just uploaded, so a 200 is always expected;
  // the review re-runs the cross-document kyc_status aggregation.
  const docId = uploadRes.json('document.id');
  if (docId) {
    const reviewRes = http.post(
      `${BASE_URL}/importers/${data.importerId}/kyc/${docId}/review`,
      JSON.stringify({ decision: 'approved', note: 'k6 load test review' }),
      { headers: adminHeaders, tags: { name: 'POST /importers/:id/kyc/:docId/review' } }
    );
    postKycReviewDuration.add(reviewRes.timings.duration);
    check(reviewRes, {
      'kyc review is 200': (r) => r.status === 200,
      'review returns success': (r) => r.json('success') === true,
    });
  }

  // 3. GET /importers/:id/kyc (list read path, target: p95 < 200ms).
  const listRes = http.get(`${BASE_URL}/importers/${data.importerId}/kyc`, {
    headers: importerHeaders,
    tags: { name: 'GET /importers/:id/kyc' },
  });
  getKycDocumentsDuration.add(listRes.timings.duration);
  check(listRes, {
    'kyc list is 200': (r) => r.status === 200,
    'list returns documents array': (r) => Array.isArray(r.json('documents')),
  });
}
