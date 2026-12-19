import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { nativeToScVal, rpc, xdr } from '@stellar/stellar-sdk';
import { TariffShieldClient } from './index.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build a minimal TariffShieldClient whose RPC server is fully mocked. */
function makeClient(simulateTransaction: (tx: unknown) => unknown) {
  const client = new TariffShieldClient({
    rpcUrl: 'http://localhost:8000',
    contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
    networkPassphrase: 'Test SDF Network ; September 2015',
    skipCompatibilityCheck: true,
  });

  // Stub server methods used by simulate()
  (client as any).server = {
    getAccount: async () => ({
      accountId: () => 'GBEB3ISGEGXFENDBEK6WCHNAJUXL4CMEPMTC3MCJ4A4NQAF6TTLLFPFD',
      sequenceNumber: () => '0',
      incrementSequenceNumber: () => {},
    }),
    simulateTransaction: async (tx: unknown) => simulateTransaction(tx),
  };

  return client;
}

/** Build the ScVal that getAccount returns for a fully-populated account. */
function makeAccountScVal(overrides: Record<string, unknown> = {}): xdr.ScVal {
  const base: Record<string, unknown> = {
    bond_id: 42n,
    collateral_balance: 1000n,
    required_collateral: 500n,
    reserve_balance: 250n,
    yield_accrued: 10n,
    is_clawbacked: false,
    collateral_last_updated: 1700000000n,
    dispute_expires_at: 1700001000n,
    pre_dispute_required: 7200n,
    dispute_raised: true,
    oracle_last_updated: 1700000500n,
    ...overrides,
  };
  return nativeToScVal(base, { type: 'map' });
}

/** Wrap an ScVal in a successful simulation result. */
function okSim(retval: xdr.ScVal): rpc.Api.SimulateTransactionSuccessResponse {
  return {
    result: { retval, auth: [] },
    cost: { cpuInsns: '0', memBytes: '0' },
    minResourceFee: '0',
    transactionData: {} as any,
    events: [],
    id: 'test',
    latestLedger: 1,
  } as unknown as rpc.Api.SimulateTransactionSuccessResponse;
}

/** Build a simulation error result. */
function errSim(): rpc.Api.SimulateTransactionErrorResponse {
  return {
    error: 'contract panic',
    cost: { cpuInsns: '0', memBytes: '0' },
    events: [],
    id: 'test',
    latestLedger: 1,
  } as unknown as rpc.Api.SimulateTransactionErrorResponse;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('TariffShieldClient.getAccount', () => {
  it('happy path: maps all TariffShieldAccount fields correctly', async () => {
    const client = makeClient(() => okSim(makeAccountScVal()));

    const account = await client.getAccount(
      'GBEB3ISGEGXFENDBEK6WCHNAJUXL4CMEPMTC3MCJ4A4NQAF6TTLLFPFD',
    );

    assert.equal(account.bondId, 42n);
    assert.equal(account.collateralBalance, 1000n);
    assert.equal(account.requiredCollateral, 500n);
    assert.equal(account.reserveBalance, 250n);
    assert.equal(account.yieldAccrued, 10n);
    assert.equal(account.isClawbacked, false);
    assert.equal(account.collateralLastUpdated, 1700000000n);
    assert.equal(account.disputeExpiresAt, 1700001000n);
    assert.equal(account.preDisputeRequired, 7200n);
    assert.equal(account.disputeRaised, true);
    assert.equal(account.oracleLastUpdated, 1700000500n);
  });

  it('dispute/oracle fields fall back to 0n when absent', async () => {
    // Omit dispute_expires_at, pre_dispute_required, oracle_last_updated
    const scVal = nativeToScVal(
      {
        bond_id: 1n,
        collateral_balance: 0n,
        required_collateral: 0n,
        reserve_balance: 0n,
        yield_accrued: 0n,
        is_clawbacked: false,
        collateral_last_updated: 0n,
        dispute_raised: false,
      },
      { type: 'map' },
    );

    const client = makeClient(() => okSim(scVal));
    const account = await client.getAccount(
      'GBEB3ISGEGXFENDBEK6WCHNAJUXL4CMEPMTC3MCJ4A4NQAF6TTLLFPFD',
    );

    assert.equal(account.disputeExpiresAt, 0n);
    assert.equal(account.preDisputeRequired, 0n);
    assert.equal(account.oracleLastUpdated, 0n);
  });

  it('error path: rejects when simulateTransaction returns a simulation error', async () => {
    const client = makeClient(() => errSim());

    await assert.rejects(
      () => client.getAccount('GBEB3ISGEGXFENDBEK6WCHNAJUXL4CMEPMTC3MCJ4A4NQAF6TTLLFPFD'),
      (err: unknown) =>
        err instanceof Error && err.message.includes('simulate get_account failed'),
    );
  });

  it('error path: rejects when simulation result has no retval', async () => {
    const noRetval = {
      result: { auth: [] },
      cost: { cpuInsns: '0', memBytes: '0' },
      minResourceFee: '0',
      transactionData: {} as any,
      events: [],
      id: 'test',
      latestLedger: 1,
    } as unknown as rpc.Api.SimulateTransactionSuccessResponse;

    const client = makeClient(() => noRetval);

    await assert.rejects(
      () => client.getAccount('GBEB3ISGEGXFENDBEK6WCHNAJUXL4CMEPMTC3MCJ4A4NQAF6TTLLFPFD'),
      (err: unknown) =>
        err instanceof Error && err.message.includes('returned no value'),
    );
  });

  it('error path: throws when a required field (bond_id) is missing and has no fallback', async () => {
    const scVal = nativeToScVal(
      {
        // bond_id intentionally absent — no ?? fallback in source
        collateral_balance: 0n,
        required_collateral: 0n,
        reserve_balance: 0n,
        yield_accrued: 0n,
        is_clawbacked: false,
        collateral_last_updated: 0n,
        dispute_raised: false,
      },
      { type: 'map' },
    );

    const client = makeClient(() => okSim(scVal));

    await assert.rejects(
      () => client.getAccount('GBEB3ISGEGXFENDBEK6WCHNAJUXL4CMEPMTC3MCJ4A4NQAF6TTLLFPFD'),
      (err: unknown) => err instanceof TypeError || err instanceof Error,
    );
  });
});
