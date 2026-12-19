/**
 * Integration coverage for the Retry-After header on the collateral rate-limit
 * response of POST /importers/:id/upload-tariff-csv (issue #557).
 *
 * Drives the real route handler in routes/importers.ts. contractClient is
 * stubbed so setRequiredCollateral raises the contract's #13 rate-limit error
 * while getAccount reports a controlled collateralLastUpdated timestamp. The
 * handler must derive Retry-After from that timestamp (+ the 24h cooldown)
 * rather than always assuming a full day remains, so the value shrinks as the
 * cooldown elapses.
 *
 * validateHtsRates reads its statutory rates from the `hts_rate_cache` table
 * (with the USITC API as a fallback); the test seeds that cache directly with
 * an overreported rate so the upload passes both the HTS and legacy CBP stages
 * and reaches the on-chain call. A live, migrated database is required.
 *
 * Run via: npm run test:integration --workspace=apps/api
 */

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

function stub(name: string, value: string) {
  if (!process.env[name]) process.env[name] = value;
}

stub('DATABASE_URL', 'postgres://test:test@localhost:5432/tariffshield_test');
stub('JWT_SECRET', 'test-stub-jwt-secret-not-used-by-this-suite-00000');
stub('STELLAR_RPC_URL', 'https://soroban-testnet.stellar.org');
stub('STELLAR_HORIZON_URL', 'https://horizon-testnet.stellar.org');
stub('STELLAR_NETWORK_PASSPHRASE', 'Test SDF Network ; September 2015');
stub('TARIFF_SHIELD_CONTRACT_ID', 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
stub('PLATFORM_STELLAR_SECRET', 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB');
stub('SURETY_STELLAR_SECRET', 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAC');

const { pool } = await import('../../db.js');
const { importersRouter } = await import('../../routes/importers.js');
const { contractClient } = await import('../../stellar.js');

const DAY_SECONDS = 86_400;
const COOLDOWN_SECONDS = DAY_SECONDS;

function route(path: string, method: string, router: any) {
  const layer = router.stack.find(
    (entry: any) => entry.route?.path === path && entry.route.methods[method]
  );
  assert.ok(layer, `${method.toUpperCase()} ${path} must be registered`);
  return layer.route.stack;
}

function response() {
  const result: { statusCode: number; body: any; headers: Record<string, string> } = {
    statusCode: 200,
    body: undefined,
    headers: {},
  };
  const res = {
    status(code: number) {
      result.statusCode = code;
      return this;
    },
    set(name: string, value: string) {
      result.headers[name] = value;
      return this;
    },
    json(body: unknown) {
      result.body = body;
      return this;
    },
  };
  return { res, result };
}

const tag = randomUUID().slice(0, 8);
const digits = () => String(Math.floor(Math.random() * 9000) + 1000);
const importerEmail = `retry-after-importer-${tag}@example.com`;
const suretyEmail = `retry-after-surety-${tag}@example.com`;

// Overreported (declared > statutory): non-blocking. First four digits are
// '1000', so lookupCbpDutyRate's deterministic mock rate is (1000 % 25) / 100
// === 0, which keeps the legacy CBP stage from adding its own block error.
const htsCode = `1000${digits()}`;
const statutoryRate = 0.1;

let importerUserId: string;
let suretyUserId: string;
let importerId: string;
let dbAvailable = false;

/** Report a collateralLastUpdated `elapsedSeconds` in the past. */
function stubLastUpdatedAgo(elapsedSeconds: number) {
  const lastUpdated = Math.floor(Date.now() / 1000) - elapsedSeconds;
  (contractClient as any).getAccount = async () => ({
    collateralLastUpdated: BigInt(lastUpdated),
  });
}

async function callUpload() {
  const handlers = route('/:id/upload-tariff-csv', 'post', importersRouter);
  const { res, result } = response();
  await handlers[0](
    {
      user: { id: suretyUserId, role: 'surety_admin' },
      params: { id: importerId },
      body: { filename: 'rl.csv', lineItems: [{ htsCode, value: 1000, dutyRate: 0.2 }] },
    },
    res,
    () => undefined
  );
  return result;
}

describe('POST /importers/:id/upload-tariff-csv Retry-After cooldown (#557)', () => {
  before(async () => {
    try {
      const importerUser = await pool.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, role)
         VALUES ($1, 'integration-test-hash', 'importer') RETURNING id`,
        [importerEmail]
      );
      importerUserId = importerUser.rows[0]!.id;

      const suretyUser = await pool.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, role)
         VALUES ($1, 'integration-test-hash', 'surety_admin') RETURNING id`,
        [suretyEmail]
      );
      suretyUserId = suretyUser.rows[0]!.id;

      const bondId = Math.floor(Math.random() * 9_000_000) + 1_000_000;
      const importer = await pool.query<{ id: string }>(
        `INSERT INTO importers (user_id, legal_name, bond_id, stellar_address, kyc_status)
         VALUES ($1, $2, $3, $4, 'approved') RETURNING id`,
        [importerUserId, `Retry After Corp ${tag}`, bondId, `G${tag.toUpperCase()}RETRYAFTERADDR`]
      );
      importerId = importer.rows[0]!.id;

      // See feature-591: hts_rate_cache has no migration in this repo.
      await pool.query(`
        CREATE TABLE IF NOT EXISTS hts_rate_cache (
          hts_code TEXT PRIMARY KEY,
          statutory_rate DOUBLE PRECISION,
          is_unavailable BOOLEAN NOT NULL DEFAULT false,
          fetched_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `);
      await pool.query(
        `INSERT INTO hts_rate_cache (hts_code, statutory_rate, is_unavailable, fetched_at)
         VALUES ($1, $2, false, now())
         ON CONFLICT (hts_code)
         DO UPDATE SET statutory_rate = EXCLUDED.statutory_rate,
                       is_unavailable = false,
                       fetched_at = now()`,
        [htsCode, statutoryRate]
      );

      // The contract rejects the update with its #13 rate-limit error.
      (contractClient as any).setRequiredCollateral = async () => {
        throw new Error('HostError: Error(Contract, #13)');
      };

      dbAvailable = true;
    } catch {
      dbAvailable = false;
    }
  });

  after(async () => {
    delete (contractClient as any).setRequiredCollateral;
    delete (contractClient as any).getAccount;

    if (dbAvailable && importerId) {
      await pool.query('DELETE FROM tariff_uploads WHERE importer_id = $1', [importerId]);
      await pool.query('DELETE FROM importers WHERE id = $1', [importerId]);
    }
    if (dbAvailable) {
      await pool.query('DELETE FROM hts_rate_cache WHERE hts_code = $1', [htsCode]);
    }
    if (dbAvailable && suretyUserId) {
      await pool.query('DELETE FROM users WHERE id IN ($1, $2)', [importerUserId, suretyUserId]);
    }
    await pool.end().catch(() => undefined);
  });

  it('reports the remaining cooldown (~3600) when the window expires in 1 hour', async (t) => {
    if (!dbAvailable) return t.skip('Database not available in this environment');

    stubLastUpdatedAgo(COOLDOWN_SECONDS - 3600);
    const result = await callUpload();

    assert.equal(result.statusCode, 429);
    assert.ok(
      Math.abs(result.body.retryAfter - 3600) <= 5,
      `expected ~3600, got ${result.body.retryAfter}`
    );
    assert.equal(result.headers['Retry-After'], String(result.body.retryAfter));
  });

  it('decreases Retry-After as elapsed time since the last update increases', async (t) => {
    if (!dbAvailable) return t.skip('Database not available in this environment');

    stubLastUpdatedAgo(3600);
    const early = await callUpload();

    stubLastUpdatedAgo(COOLDOWN_SECONDS - 3600);
    const late = await callUpload();

    assert.equal(early.statusCode, 429);
    assert.equal(late.statusCode, 429);
    assert.ok(
      late.body.retryAfter < early.body.retryAfter,
      `expected ${late.body.retryAfter} < ${early.body.retryAfter}`
    );
    // A flat now+86400 would make both responses report the same value.
    assert.notEqual(early.body.retryAfter, late.body.retryAfter);
  });

  it('keeps the 429 status, error message and other body fields unchanged', async (t) => {
    if (!dbAvailable) return t.skip('Database not available in this environment');

    stubLastUpdatedAgo(1800);
    const result = await callUpload();

    assert.equal(result.statusCode, 429);
    assert.equal(result.body.error, 'rate limit exceeded');
    assert.equal(
      result.body.message,
      'collateral requirements can only be updated once per 24 hours'
    );
    assert.equal(typeof result.body.retryAfter, 'number');
  });
});
