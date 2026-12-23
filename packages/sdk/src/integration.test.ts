/**
 * Integration tests for the SDK's write and read paths against a mocked Soroban RPC server. The client is
 * built with an injected `server`, so each test controls exactly what sendTransaction, getTransaction and
 * simulateTransaction return, and the real transaction building, signing and result parsing still run.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Account, Keypair, Networks, StrKey, nativeToScVal, rpc, type xdr } from '@stellar/stellar-sdk';
import { TariffShieldClient, TariffShieldShapeError, type InvokeResult } from './index.js';

const CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 1));

interface MockTx {
  status: 'SUCCESS' | 'FAILED' | 'NOT_FOUND';
  ledger: number;
  applicationOrder: number;
  returnValue?: xdr.ScVal;
}

interface MockOptions {
  /** Hashes returned by successive sendTransaction calls, each paired with the getTransaction result for it. */
  submissions?: { hash: string; result: MockTx }[];
  /** When set, sendTransaction answers with this error status instead (a contract or network rejection). */
  rejectWith?: unknown;
  /** The simulated get_account / get_collateral_history return value, read at call time. */
  simulated?: () => xdr.ScVal;
}

/** A Soroban RPC stand-in that answers the four calls the SDK makes, from the scripted options. */
function mockServer(opts: MockOptions) {
  const queue = [...(opts.submissions ?? [])];
  const results = new Map<string, MockTx>();
  for (const s of queue) results.set(s.hash, s.result);
  const server = {
    getAccount: async (address: string) => new Account(address, '1'),
    prepareTransaction: async (tx: unknown) => tx,
    sendTransaction: async () => {
      if (opts.rejectWith !== undefined) return { status: 'ERROR', errorResult: opts.rejectWith };
      const next = queue.shift();
      if (!next) throw new Error('mockServer: no scripted submission left');
      return { status: 'PENDING', hash: next.hash };
    },
    getTransaction: async (hash: string) => {
      const result = results.get(hash);
      if (!result) throw new Error(`mockServer: unknown hash ${hash}`);
      return result;
    },
    simulateTransaction: async () => ({
      result: { retval: opts.simulated ? opts.simulated() : nativeToScVal(null) },
    }),
  };
  return server as unknown as rpc.Server;
}

const client = (server: rpc.Server) =>
  new TariffShieldClient({
    contractId: CONTRACT_ID,
    networkPassphrase: Networks.TESTNET,
    server,
    skipCompatibilityCheck: true,
  });

describe('InvokeResult metadata across write methods (#547)', () => {
  // ledgerSequence and applicationOrder pair with each other to identify an event (see the InvokeResult docstring),
  // so each write must report the values of its own transaction, never a shared default.
  it('threads each transaction\'s ledgerSequence and applicationOrder through unchanged', async () => {
    const admin = Keypair.random();
    const importer = Keypair.random().publicKey();
    const server = mockServer({
      submissions: [
        { hash: 'h-register', result: { status: 'SUCCESS', ledger: 1001, applicationOrder: 3 } },
        { hash: 'h-deposit', result: { status: 'SUCCESS', ledger: 1005, applicationOrder: 7 } },
        { hash: 'h-yield', result: { status: 'SUCCESS', ledger: 1010, applicationOrder: 1 } },
      ],
    });
    const c = client(server);

    const register: InvokeResult<null> = await c.registerImporter(admin, importer, 42n, 500n);
    const deposit: InvokeResult<null> = await c.depositCollateral(admin, importer, importer, 100n);
    const yieldRun: InvokeResult<null> = await c.accrueYield(admin, importer, 5n);

    assert.deepEqual([register.txHash, register.ledgerSequence, register.applicationOrder], ['h-register', 1001, 3]);
    assert.deepEqual([deposit.txHash, deposit.ledgerSequence, deposit.applicationOrder], ['h-deposit', 1005, 7]);
    assert.deepEqual([yieldRun.txHash, yieldRun.ledgerSequence, yieldRun.applicationOrder], ['h-yield', 1010, 1]);

    for (const r of [register, deposit, yieldRun]) {
      assert.equal(typeof r.ledgerSequence, 'number');
      assert.equal(typeof r.applicationOrder, 'number');
    }
  });
});

describe('clawback then getAccount (#546)', () => {
  const frozenAccount = {
    bond_id: 42n,
    collateral_balance: 0n,
    required_collateral: 500n,
    reserve_balance: 0n,
    yield_accrued: 0n,
    is_clawbacked: true,
    collateral_last_updated: 1_700_000_000n,
  };

  it('reads isClawbacked=true with zeroed balances after a clawback', async () => {
    const admin = Keypair.random();
    const importer = Keypair.random().publicKey();
    const server = mockServer({
      submissions: [{ hash: 'h-claw', result: { status: 'SUCCESS', ledger: 2000, applicationOrder: 2, returnValue: nativeToScVal(0n, { type: 'i128' }) } }],
      simulated: () => nativeToScVal(frozenAccount),
    });
    const c = client(server);

    const clawed = await c.clawback(admin, importer);
    assert.equal(clawed.txHash, 'h-claw');

    const account = await c.getAccount(importer);
    assert.equal(account.isClawbacked, true);
    assert.equal(account.collateralBalance, 0n);
    assert.equal(account.reserveBalance, 0n);
  });

  it('rejects a deposit into the frozen account with the contract rejection', async () => {
    const admin = Keypair.random();
    const importer = Keypair.random().publicKey();
    const c = client(mockServer({ rejectWith: 'AccountFrozen' }));

    await assert.rejects(c.depositCollateral(admin, importer, importer, 100n), /send failed.*AccountFrozen/);
  });
});

describe('dispute lifecycle (#545)', () => {
  // Skipped until #518 is resolved: setRequiredCollateral is the first step of this flow, and the issue requires the
  // whole chain to be skipped until that step can be relied on. Remove the skip when #518 lands.
  it.skip('runs setRequiredCollateral, raiseDispute and resolveDispute (accept=true, then accept=false) against one mocked server', async () => {
    const admin = Keypair.random();
    const importer = Keypair.random();
    const submissions = ['h-set', 'h-raise', 'h-resolve-accept', 'h-raise-2', 'h-resolve-reject'].map((hash, i) => ({
      hash,
      result: { status: 'SUCCESS' as const, ledger: 3000 + i, applicationOrder: i + 1 },
    }));
    const c = client(mockServer({ submissions }));

    await c.setRequiredCollateral([admin], importer.publicKey(), 800n);
    await c.raiseDispute(importer, importer.publicKey());
    await c.resolveDispute(admin, importer.publicKey(), true);
    await c.raiseDispute(importer, importer.publicKey());
    await c.resolveDispute(admin, importer.publicKey(), false);
  });
});
