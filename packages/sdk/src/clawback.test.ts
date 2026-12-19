/**
 * Unit tests for TariffShieldClient.clawback (#532).
 *
 * Covers:
 *  - Happy path: resolved result bigint matches the mocked clawed-back amount
 *  - Happy path: only the importer address is encoded as an argument
 *  - Error path: rejects when sendTransaction returns status ERROR
 *  - Error path: rejects when getTransaction status is FAILED
 */
import { describe, it, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Address, Keypair, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { TariffShieldClient } from './index.js';

// ── helpers ──────────────────────────────────────────────────────────────────

const IMPORTER = Keypair.random().publicKey();
const SIGNER = Keypair.random();
const TX_HASH = 'aaaa1234';
const CLAWED_AMOUNT = 999_000n;

/** Encode a bigint as an i128 ScVal (same encoding used by the contract). */
function i128ScVal(n: bigint): xdr.ScVal {
  return nativeToScVal(n, { type: 'i128' });
}

/** Minimal stub for rpc.Server that records calls to sendTransaction. */
function makeServer(opts: {
  sendStatus?: string;
  getTxStatus?: string;
  returnValue?: xdr.ScVal;
  captureArgs?: { args: xdr.ScVal[] };
}) {
  return {
    getAccount: mock.fn(async (_pk: string) => ({
      accountId: () => _pk,
      sequenceNumber: () => '0',
      incrementSequenceNumber: () => {},
    })),
    prepareTransaction: mock.fn(async (tx: { sign: (k: Keypair) => void }) => tx),
    sendTransaction: mock.fn(async () => ({
      status: opts.sendStatus ?? 'PENDING',
      hash: TX_HASH,
      errorResult: opts.sendStatus === 'ERROR' ? { code: 'tx_failed' } : undefined,
    })),
    getTransaction: mock.fn(async () => ({
      status: opts.getTxStatus ?? 'SUCCESS',
      returnValue: opts.returnValue ?? i128ScVal(CLAWED_AMOUNT),
      ledger: 42,
      applicationOrder: 1,
      resultXdr: undefined,
    })),
  };
}

/** Build a TariffShieldClient whose contract.call captures its arguments. */
function makeClient(serverStub: ReturnType<typeof makeServer>) {
  const capturedArgs: xdr.ScVal[][] = [];
  const contractStub = {
    call: mock.fn((_method: string, ...args: xdr.ScVal[]) => {
      capturedArgs.push(args);
      // Return a minimal Soroban operation placeholder accepted by TransactionBuilder.
      return {
        type: 'invokeHostFunction',
        func: { switch: () => ({}) },
        auth: [],
        toXDRObject: () => ({ toXDR: () => Buffer.alloc(0) }),
      } as unknown as ReturnType<InstanceType<typeof import('@stellar/stellar-sdk').Contract>['call']>;
    }),
  };

  const client = new TariffShieldClient({
    contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
    networkPassphrase: 'Test SDF Network ; September 2015',
    skipCompatibilityCheck: true,
    server: serverStub as unknown as Parameters<typeof TariffShieldClient['prototype']['clawback']>[0] extends never ? never : any,
    txTimeoutSeconds: 30,
  });

  // Inject the contract stub so we can inspect arguments.
  (client as unknown as { contract: typeof contractStub }).contract = contractStub;

  return { client, capturedArgs };
}

// ── tests ─────────────────────────────────────────────────────────────────────

describe('TariffShieldClient.clawback', () => {
  describe('happy path', () => {
    it('resolves with the clawed-back bigint decoded via scValToNative', async () => {
      const server = makeServer({ returnValue: i128ScVal(CLAWED_AMOUNT) });
      const { client } = makeClient(server);

      const result = await client.clawback(SIGNER, IMPORTER);

      assert.equal(result.txHash, TX_HASH);
      assert.equal(result.result, CLAWED_AMOUNT);
      assert.equal(typeof result.result, 'bigint');
    });

    it('encodes only the importer address as the sole contract argument', async () => {
      const server = makeServer({});
      const { client, capturedArgs } = makeClient(server);

      await client.clawback(SIGNER, IMPORTER);

      assert.equal(capturedArgs.length, 1, 'contract.call should be invoked once');
      const args = capturedArgs[0];
      assert.equal(args.length, 1, 'exactly one argument should be passed');

      // Decode the ScVal back to an Address and confirm it matches the importer.
      const decoded = Address.fromScVal(args[0]).toString();
      assert.equal(decoded, IMPORTER);
    });
  });

  describe('error path', () => {
    it('rejects when sendTransaction returns status ERROR', async () => {
      const server = makeServer({ sendStatus: 'ERROR' });
      const { client } = makeClient(server);

      await assert.rejects(
        () => client.clawback(SIGNER, IMPORTER),
        (err: Error) => {
          assert.ok(err instanceof Error);
          assert.ok(err.message.includes('send failed'), `unexpected message: ${err.message}`);
          return true;
        },
      );
    });

    it('rejects when getTransaction status is FAILED', async () => {
      const server = makeServer({ getTxStatus: 'FAILED' });
      const { client } = makeClient(server);

      await assert.rejects(
        () => client.clawback(SIGNER, IMPORTER),
        (err: Error) => {
          assert.ok(err instanceof Error);
          assert.ok(
            err.message.includes('FAILED'),
            `expected FAILED in message, got: ${err.message}`,
          );
          return true;
        },
      );
    });
  });
});
