/**
 * Documented usage examples for the shared RPC mock utilities (#519).
 *
 * This file doubles as both a test suite (verifying the factories behave
 * correctly) and living documentation showing how to build a
 * TariffShieldClient for unit tests.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, scValToNative } from '@stellar/stellar-sdk';
import {
  makeMockServer,
  makeSimulationSuccess,
  makeSimulationError,
  makeGetTxSuccess,
  makeGetTxNotFound,
  makeGetTxFailed,
  makeSendTxPending,
  makeSendTxError,
  makeMockAccount,
  scVal,
} from './test-utils.js';
import { TariffShieldClient } from './index.js';

// ── TariffShieldClient construction with mocked server ────────────────────────

function makeClient(server: ReturnType<typeof makeMockServer>) {
  return new TariffShieldClient({
    contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
    networkPassphrase: 'Test SDF Network ; September 2015',
    skipCompatibilityCheck: true,
    server: server as unknown as ConstructorParameters<typeof TariffShieldClient>[0]['server'],
    txTimeoutSeconds: 30,
  });
}

// ── scVal helpers ─────────────────────────────────────────────────────────────

describe('scVal helpers', () => {
  it('i128 round-trips through scValToNative', () => {
    const amount = 1_234_567n;
    const val = scVal.i128(amount);
    assert.equal(scValToNative(val), amount);
  });

  it('u64 round-trips through scValToNative', () => {
    const ts = 9_999_999n;
    const val = scVal.u64(ts);
    assert.equal(scValToNative(val), ts);
  });

  it('bool round-trips through scValToNative', () => {
    assert.equal(scValToNative(scVal.bool(true)), true);
    assert.equal(scValToNative(scVal.bool(false)), false);
  });

  it('void produces the void ScVal', () => {
    const v = scVal.void();
    assert.equal(v.switch().name, 'scvVoid');
  });

  it('address encodes a valid Stellar public key', () => {
    const pk = Keypair.random().publicKey();
    const val = scVal.address(pk);
    assert.equal(val.switch().name, 'scvAddress');
  });
});

// ── Simulation fixtures ───────────────────────────────────────────────────────

describe('simulation fixtures', () => {
  it('makeSimulationSuccess carries the given returnValue', () => {
    const retval = scVal.i128(42n);
    const sim = makeSimulationSuccess(retval);
    assert.ok(sim.result?.retval);
    assert.equal(scValToNative(sim.result.retval), 42n);
  });

  it('makeSimulationError carries the error string', () => {
    const sim = makeSimulationError('contract panic');
    assert.equal(sim.error, 'contract panic');
    assert.equal(sim.result, undefined);
  });
});

// ── sendTransaction fixtures ──────────────────────────────────────────────────

describe('sendTransaction fixtures', () => {
  it('makeSendTxPending has PENDING status and provided hash', () => {
    const r = makeSendTxPending('abc123');
    assert.equal(r.status, 'PENDING');
    assert.equal(r.hash, 'abc123');
  });

  it('makeSendTxError has ERROR status and errorResult', () => {
    const r = makeSendTxError('err_hash');
    assert.equal(r.status, 'ERROR');
    assert.ok(r.errorResult);
  });
});

// ── getTransaction fixtures ───────────────────────────────────────────────────

describe('getTransaction fixtures', () => {
  it('makeGetTxSuccess carries returnValue and ledger info', () => {
    const r = makeGetTxSuccess(scVal.i128(10n), 100, 2);
    assert.equal(r.status, 'SUCCESS');
    assert.equal(scValToNative(r.returnValue), 10n);
    assert.equal(r.ledger, 100);
    assert.equal(r.applicationOrder, 2);
  });

  it('makeGetTxNotFound has NOT_FOUND status', () => {
    assert.equal(makeGetTxNotFound().status, 'NOT_FOUND');
  });

  it('makeGetTxFailed has FAILED status', () => {
    assert.equal(makeGetTxFailed().status, 'FAILED');
  });
});

// ── makeMockAccount ───────────────────────────────────────────────────────────

describe('makeMockAccount', () => {
  it('returns an account stub with the given public key', () => {
    const pk = Keypair.random().publicKey();
    const acct = makeMockAccount(pk);
    assert.equal(acct.accountId(), pk);
  });
});

// ── makeMockServer integration ────────────────────────────────────────────────

describe('makeMockServer', () => {
  it('provides a server accepted by TariffShieldClient constructor', () => {
    const server = makeMockServer({ returnValue: scVal.i128(999n) });
    assert.doesNotThrow(() => makeClient(server));
  });

  it('getAccount stub resolves with a matching account', async () => {
    const pk = Keypair.random().publicKey();
    const server = makeMockServer({});
    const acct = await server.getAccount(pk);
    assert.equal(acct.accountId(), pk);
  });

  it('simulateTransaction returns a success response by default', async () => {
    const server = makeMockServer({ returnValue: scVal.i128(50n) });
    const sim = await server.simulateTransaction(null);
    assert.ok('result' in sim && sim.result?.retval);
    assert.equal(scValToNative(sim.result.retval), 50n);
  });

  it('simulateTransaction returns an error response when configured', async () => {
    const server = makeMockServer({
      simulationResponse: makeSimulationError('bad input'),
    });
    const sim = await server.simulateTransaction(null);
    assert.ok('error' in sim);
    assert.equal((sim as { error: string }).error, 'bad input');
  });

  it('sendTransaction returns PENDING by default', async () => {
    const server = makeMockServer({});
    const r = await server.sendTransaction(null);
    assert.equal(r.status, 'PENDING');
  });

  it('sendTransaction returns ERROR when configured', async () => {
    const server = makeMockServer({ sendStatus: 'ERROR' });
    const r = await server.sendTransaction(null);
    assert.equal(r.status, 'ERROR');
  });

  it('getTransaction returns SUCCESS by default', async () => {
    const server = makeMockServer({ returnValue: scVal.i128(77n) });
    const r = await server.getTransaction('hash');
    assert.equal(r.status, 'SUCCESS');
    if (r.status === 'SUCCESS') {
      assert.equal(scValToNative(r.returnValue), 77n);
    }
  });

  it('getTransaction sequences NOT_FOUND then SUCCESS', async () => {
    const server = makeMockServer({
      getTxStatuses: ['NOT_FOUND', 'SUCCESS'],
      returnValue: scVal.i128(1n),
    });
    const first = await server.getTransaction('h');
    assert.equal(first.status, 'NOT_FOUND');
    const second = await server.getTransaction('h');
    assert.equal(second.status, 'SUCCESS');
  });

  it('getTransaction returns FAILED when configured', async () => {
    const server = makeMockServer({ getTxStatuses: ['FAILED'] });
    const r = await server.getTransaction('h');
    assert.equal(r.status, 'FAILED');
  });
});
