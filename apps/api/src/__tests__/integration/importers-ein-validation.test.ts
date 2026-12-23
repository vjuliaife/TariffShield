/**
 * Tests for Importer EIN Validation (#2)
 *
 * Covers:
 * - Zod schema for EIN field enforcing regex /^\d{2}-\d{7}$/
 * - Rejection of invalid EIN formats returning HTTP 422 with descriptive error message
 * - Rejection of empty EIN ("")
 * - Rejection of EIN with letters ("AB-1234567")
 * - Rejection of EIN with wrong digit count ("1-1234567", "12-123456", "123-1234567")
 * - Acceptance of valid EIN ("12-3456789")
 * - Rejection of non-EIN errors with HTTP 400
 */

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express, { type Express } from 'express';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import pg from 'pg';

function stub(name: string, value: string) {
  if (!process.env[name]) process.env[name] = value;
}

// 1. Setup in-memory TCP responder for Redis (handles offline / no-Redis environments)
const dummyRedis = net.createServer((sock) => {
  sock.on('data', () => {
    try {
      sock.write('+PONG\r\n');
    } catch {}
  });
  sock.on('error', () => {});
});

await new Promise<void>((resolve) => {
  dummyRedis.listen(0, '127.0.0.1', () => {
    const address = dummyRedis.address() as net.AddressInfo;
    stub('REDIS_URL', `redis://127.0.0.1:${address.port}`);
    resolve();
  });
});

stub('JWT_SECRET', 'test-stub-jwt-secret-not-used-by-this-suite-00000');
stub('STELLAR_RPC_URL', 'https://soroban-testnet.stellar.org');
stub('STELLAR_HORIZON_URL', 'https://horizon-testnet.stellar.org');
stub('STELLAR_NETWORK_PASSPHRASE', 'Test SDF Network ; September 2015');
stub('TARIFF_SHIELD_CONTRACT_ID', 'CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526');
stub('PLATFORM_STELLAR_SECRET', 'SCXFWEO3JMS5MPCKNRPMSA65DGRFCFF7JWZV6PLSK7C76FLLSU5V77G6');
stub('SURETY_STELLAR_SECRET', 'SCXFWEO3JMS5MPCKNRPMSA65DGRFCFF7JWZV6PLSK7C76FLLSU5V77G6');
stub('DATABASE_URL', 'postgres://postgres:postgres@localhost:5432/tariffshield_test');

const { Pool } = pg;
const { signToken } = await import('../../auth.js');
const { txSubmitQueue } = await import('../../queue.js');
const {
  importersRouter,
  EinSchema,
  einSchema,
  CreateImporterSchema,
  EIN_REGEX,
} = await import('../../routes/importers.js');

let app: Express;
let originalPoolQuery: any;
const testUserId = randomUUID();
const testSessionId = randomUUID();
const importerToken = signToken({
  id: testUserId,
  email: 'importer-ein-test@example.com',
  role: 'importer',
  sessionId: testSessionId,
});

function postImporter(body: Record<string, unknown>): Promise<{ status: number; body: any }> {
  return new Promise((resolve) => {
    let statusCode = 200;
    const responseHeaders: Record<string, string> = {};
    const res: any = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      setHeader(name: string, value: string) {
        responseHeaders[name.toLowerCase()] = value;
        return this;
      },
      getHeader(name: string) {
        return responseHeaders[name.toLowerCase()];
      },
      json(data: any) {
        resolve({ status: statusCode, body: data });
        return this;
      },
      send(data: any) {
        resolve({ status: statusCode, body: data });
        return this;
      },
    };

    const headers: Record<string, string> = {
      authorization: `Bearer ${importerToken}`,
      'content-type': 'application/json',
    };

    const req: any = {
      method: 'POST',
      url: '/importers',
      path: '/importers',
      headers,
      header(name: string) {
        return headers[name.toLowerCase()];
      },
      get(name: string) {
        return headers[name.toLowerCase()];
      },
      body,
      query: {},
      log: { error: () => {}, info: () => {}, warn: () => {} },
    };

    (app as any).handle(req, res, (err: any) => {
      if (err) resolve({ status: 500, body: { error: err.message } });
      else resolve({ status: 404, body: { error: 'not found' } });
    });
  });
}

describe('EIN Format Validation (#2)', () => {
  before(() => {
    originalPoolQuery = Pool.prototype.query;
    (Pool.prototype as any).query = async function (textOrConfig: any, values?: any[]) {
      const text = (typeof textOrConfig === 'string' ? textOrConfig : textOrConfig.text).trim();

      if (text.includes('SELECT privacy_reacceptance_required FROM users WHERE id = $1')) {
        return { rowCount: 1, rows: [{ privacy_reacceptance_required: false }] };
      }
      if (text.includes('SELECT tos_reacceptance_required FROM users WHERE id = $1')) {
        return { rowCount: 1, rows: [{ tos_reacceptance_required: false }] };
      }
      if (text.includes('FROM user_sessions WHERE id = $1') || text.includes('FROM user_sessions')) {
        return {
          rowCount: 1,
          rows: [{ id: values ? values[0] : testSessionId, user_id: testUserId, expires_at: new Date(Date.now() + 86400000) }],
        };
      }
      if (text.includes('UPDATE user_sessions') || text.includes('UPDATE sessions')) {
        return { rowCount: 1, rows: [] };
      }
      return { rowCount: 0, rows: [] };
    };

    app = express();
    app.use(express.json());
    app.use('/importers', importersRouter);
  });

  after(async () => {
    if (originalPoolQuery) {
      Pool.prototype.query = originalPoolQuery;
    }
    try {
      await txSubmitQueue.close();
    } catch {}
    try {
      dummyRedis.close();
    } catch {}
    // Ensure clean exit if any unref'd sockets remain
    setTimeout(() => {
      process.exit(0);
    }, 500).unref();
  });

  describe('EinSchema unit validation', () => {
    it('matches regex pattern /^\\d{2}-\\d{7}$/', () => {
      assert.equal(EIN_REGEX.source, '^\\d{2}-\\d{7}$');
      assert.ok(einSchema, 'einSchema alias is exported');
      assert.ok(EinSchema, 'EinSchema is exported');
    });

    it('accepts valid EINs', () => {
      const validCases = ['12-3456789', '00-0000000', '99-9999999', '84-1234567'];
      for (const ein of validCases) {
        const result = EinSchema.safeParse(ein);
        assert.equal(result.success, true, `Expected ${ein} to be valid`);
      }
    });

    it('rejects empty EIN string', () => {
      const result = EinSchema.safeParse('');
      assert.equal(result.success, false);
      assert.match(result.error!.issues[0]!.message, /Invalid EIN format/i);
    });

    it('rejects EIN containing letters', () => {
      const letterCases = ['AB-1234567', '12-ABCDEFG', 'XX-XXXXXXX', '1A-2345678'];
      for (const ein of letterCases) {
        const result = EinSchema.safeParse(ein);
        assert.equal(result.success, false, `Expected letter case ${ein} to fail`);
        assert.match(result.error!.issues[0]!.message, /Invalid EIN format/i);
      }
    });

    it('rejects EIN with wrong digit counts', () => {
      const wrongCountCases = [
        '1-1234567',    // 1 digit before hyphen
        '123-1234567',  // 3 digits before hyphen
        '12-123456',    // 6 digits after hyphen
        '12-12345678',  // 8 digits after hyphen
        '123456789',    // missing hyphen
        '12--3456789',  // double hyphen
      ];
      for (const ein of wrongCountCases) {
        const result = EinSchema.safeParse(ein);
        assert.equal(result.success, false, `Expected wrong count ${ein} to fail`);
        assert.match(result.error!.issues[0]!.message, /Invalid EIN format/i);
      }
    });

    it('rejects non-string or undefined EIN values', () => {
      assert.equal(EinSchema.safeParse(undefined).success, false);
      assert.equal(EinSchema.safeParse(null).success, false);
      assert.equal(EinSchema.safeParse(123456789).success, false);
    });
  });

  describe('CreateImporterSchema validation', () => {
    const baseValid = {
      legalName: 'Apex Imports LLC',
      ein: '12-3456789',
      bondId: 4401,
      initialRequiredCollateral: '5000000000',
    };

    it('passes when valid EIN is provided', () => {
      const result = CreateImporterSchema.safeParse(baseValid);
      assert.equal(result.success, true);
    });

    it('fails when ein is empty string', () => {
      const result = CreateImporterSchema.safeParse({ ...baseValid, ein: '' });
      assert.equal(result.success, false);
      const einIssue = result.error!.issues.find((i) => i.path.includes('ein'));
      assert.ok(einIssue, 'Must flag an issue on ein');
    });

    it('fails when ein has letters', () => {
      const result = CreateImporterSchema.safeParse({ ...baseValid, ein: 'AB-1234567' });
      assert.equal(result.success, false);
      const einIssue = result.error!.issues.find((i) => i.path.includes('ein'));
      assert.ok(einIssue);
    });

    it('fails when ein has wrong digit count', () => {
      const result = CreateImporterSchema.safeParse({ ...baseValid, ein: '12-123456' });
      assert.equal(result.success, false);
      const einIssue = result.error!.issues.find((i) => i.path.includes('ein'));
      assert.ok(einIssue);
    });
  });

  describe('POST /importers HTTP endpoint EIN validation', () => {
    const validBody = {
      legalName: 'Valid Importer Corp',
      bondId: 5501,
      initialRequiredCollateral: '5000000000',
    };

    it('returns HTTP 422 with descriptive error message when EIN is empty string', async () => {
      const res = await postImporter({
        ...validBody,
        ein: '',
      });
      assert.equal(res.status, 422, 'Empty EIN must return HTTP 422');
      assert.equal(res.body.target, 'ein');
      assert.match(res.body.error, /Invalid EIN format\. Must match XX-XXXXXXX/i);
    });

    it('returns HTTP 422 with descriptive error message when EIN contains letters', async () => {
      const res = await postImporter({
        ...validBody,
        ein: 'AB-1234567',
      });
      assert.equal(res.status, 422, 'EIN with letters must return HTTP 422');
      assert.equal(res.body.target, 'ein');
      assert.match(res.body.error, /Invalid EIN format\. Must match XX-XXXXXXX/i);
    });

    it('returns HTTP 422 when EIN has 1 digit prefix (1-1234567)', async () => {
      const res = await postImporter({
        ...validBody,
        ein: '1-1234567',
      });
      assert.equal(res.status, 422, '1-digit prefix must return HTTP 422');
      assert.equal(res.body.target, 'ein');
      assert.match(res.body.error, /Invalid EIN format\. Must match XX-XXXXXXX/i);
    });

    it('returns HTTP 422 when EIN has 6 digit suffix (12-123456)', async () => {
      const res = await postImporter({
        ...validBody,
        ein: '12-123456',
      });
      assert.equal(res.status, 422, '6-digit suffix must return HTTP 422');
      assert.equal(res.body.target, 'ein');
      assert.match(res.body.error, /Invalid EIN format\. Must match XX-XXXXXXX/i);
    });

    it('returns HTTP 422 when EIN has 3 digit prefix (123-1234567)', async () => {
      const res = await postImporter({
        ...validBody,
        ein: '123-1234567',
      });
      assert.equal(res.status, 422, '3-digit prefix must return HTTP 422');
      assert.equal(res.body.target, 'ein');
      assert.match(res.body.error, /Invalid EIN format\. Must match XX-XXXXXXX/i);
    });

    it('returns HTTP 422 when EIN is missing from request body', async () => {
      const res = await postImporter({
        ...validBody,
      });
      assert.equal(res.status, 422, 'Missing EIN must return HTTP 422');
      assert.equal(res.body.target, 'ein');
      assert.ok(res.body.error);
    });

    it('returns HTTP 400 for general input error when EIN is valid but legalName is missing', async () => {
      const res = await postImporter({
        ein: '12-3456789',
        bondId: 5501,
        initialRequiredCollateral: '5000000000',
      });
      assert.equal(res.status, 400, 'Missing non-EIN field must return HTTP 400');
      assert.equal(res.body.error, 'invalid input');
      assert.equal(res.body.target, 'body');
    });
  });
});
