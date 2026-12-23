/**
 * Error-path unit tests for TariffShieldClient.depositCollateral.
 *
 * Covers the branches at packages/sdk/src/index.ts lines 99-110:
 *   - sendTransaction responds with status ERROR  → rejects with send-failed message
 *   - getTransaction resolves with status FAILED  → rejects with tx-hash + status
 *
 * No live RPC connection is used — the Soroban RPC server is injected as a
 * fake object via the `server` option, following the same pattern used in
 * scripts/__tests__/rotate-admin.test.ts.
 *
 * Run via: cd packages/sdk && npm test
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, Networks, Account } from '@stellar/stellar-sdk';
import { TariffShieldClient } from './index.js';

// A minimal fake Soroban account that TransactionBuilder accepts.
const FAKE_PUBLIC_KEY = Keypair.random().publicKey();
const fakeAccount = new Account(FAKE_PUBLIC_KEY, '0');

/** Build a fake RPC server that returns the given sendTransaction response. */
function makeServer(opts: {
  sendStatus: 'ERROR' | 'PENDING';
  sendErrorResult?: unknown;
  sendHash?: string;
  getTransactionStatus?: 'FAILED' | 'NOT_FOUND' | 'SUCCESS';
}) {
  return {
    getAccount: async () => fakeAccount,
    prepareTransaction: async (tx: unknown) => {
      // Return something that quacks like a Transaction (has .sign())
      return Object.assign(Object.create((tx as object).constructor.prototype), tx, {
        sign: () => {},
      }) as unknown;
    },
    sendTransaction: async () => ({
      status: opts.sendStatus,
      hash: opts.sendHash ?? 'deadbeefdeadbeef',
      errorResult: opts.sendErrorResult ?? { code: 'txBAD_SEQ' },
    }),
    getTransaction: async () => ({
      status: opts.getTransactionStatus ?? 'FAILED',
      ledger: 100,
      applicationOrder: 1,
      returnValue: null,
    }),
  };
}

const SIGNER = Keypair.random();
const CONTRACT_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4';

describe('TariffShieldClient.depositCollateral — error paths', () => {
  it('rejects when sendTransaction responds with status ERROR', async () => {
    const server = makeServer({
      sendStatus: 'ERROR',
      sendErrorResult: { code: 'txBAD_AUTH' },
    });

    const client = new TariffShieldClient({
      server: server as any,
      contractId: CONTRACT_ID,
      networkPassphrase: Networks.TESTNET,
      skipCompatibilityCheck: true,
    });

    await assert.rejects(
      () => client.depositCollateral(SIGNER, FAKE_PUBLIC_KEY, FAKE_PUBLIC_KEY, 1000n),
      (err: unknown) => {
        assert.ok(err instanceof Error, 'should throw an Error');
        assert.match(err.message, /send failed/i);
        return true;
      }
    );
  });

  it('rejects when getTransaction resolves with status FAILED', async () => {
    const TX_HASH = 'cafebabecafebabe1234';
    const server = makeServer({
      sendStatus: 'PENDING',
      sendHash: TX_HASH,
      getTransactionStatus: 'FAILED',
    });

    const client = new TariffShieldClient({
      server: server as any,
      contractId: CONTRACT_ID,
      networkPassphrase: Networks.TESTNET,
      skipCompatibilityCheck: true,
    });

    await assert.rejects(
      () => client.depositCollateral(SIGNER, FAKE_PUBLIC_KEY, FAKE_PUBLIC_KEY, 1000n),
      (err: unknown) => {
        assert.ok(err instanceof Error, 'should throw an Error');
        assert.match(err.message, new RegExp(TX_HASH), 'error message must include the tx hash');
        assert.match(err.message, /FAILED/, 'error message must include the failed status');
        return true;
      }
    );
  });

  it('error message includes tx hash and status for debuggability', async () => {
    const TX_HASH = 'debug1234hash5678';
    const server = makeServer({
      sendStatus: 'PENDING',
      sendHash: TX_HASH,
      getTransactionStatus: 'FAILED',
    });

    const client = new TariffShieldClient({
      server: server as any,
      contractId: CONTRACT_ID,
      networkPassphrase: Networks.TESTNET,
      skipCompatibilityCheck: true,
    });

    let caught: Error | undefined;
    try {
      await client.depositCollateral(SIGNER, FAKE_PUBLIC_KEY, FAKE_PUBLIC_KEY, 500n);
    } catch (e) {
      caught = e as Error;
    }

    assert.ok(caught, 'expected depositCollateral to reject');
    assert.ok(
      caught.message.includes(TX_HASH),
      `expected error message to include tx hash "${TX_HASH}", got: ${caught.message}`
    );
    assert.ok(
      caught.message.includes('FAILED'),
      `expected error message to include status "FAILED", got: ${caught.message}`
    );
  });
});
