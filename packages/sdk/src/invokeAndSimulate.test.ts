import { afterEach, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { Account, Address, Keypair, Networks, StrKey, rpc } from '@stellar/stellar-sdk';
import { TariffShieldClient } from './index.js';

const CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 7));
const SIGNER = Keypair.random();
const IMPORTER = Keypair.random().publicKey();
// Hardcoded in TariffShieldClient.simulate as the read-only source account.
const SIMULATE_SOURCE = 'GBEB3ISGEGXFENDBEK6WCHNAJUXL4CMEPMTC3MCJ4A4NQAF6TTLLFPFD';

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

function clientWith(server: Record<string, unknown>) {
  return new TariffShieldClient({
    contractId: CONTRACT_ID,
    networkPassphrase: Networks.TESTNET,
    server: server as unknown as rpc.Server,
    skipCompatibilityCheck: true,
  });
}

afterEach(() => mock.timers.reset());

describe('invokeAndSubmit: send failure', () => {
  // Shared by every write method, so one representative method is enough.
  it('throws with the JSON-stringified errorResult and never polls getTransaction', async () => {
    const getTransaction = mock.fn(async () => ({ status: 'NOT_FOUND' }));
    const client = clientWith({
      getAccount: async (id: string) => new Account(id, '1'),
      prepareTransaction: async (tx: unknown) => tx,
      sendTransaction: async () => ({ status: 'ERROR', hash: 'unused', errorResult: { code: -1 } }),
      getTransaction,
    });

    await assert.rejects(
      client.registerImporter(SIGNER, IMPORTER, 1n, 100n),
      (err: Error) => err.message === `send failed: ${JSON.stringify({ code: -1 })}`,
    );
    assert.equal(getTransaction.mock.callCount(), 0);
  });
});

describe('invokeAndSubmit: confirmation window', () => {
  // There is no retry or backoff at the RPC layer. The only resilience is this fixed polling window.
  it('polls every 1500ms, then rejects with the hash and NOT_FOUND after 60 seconds', async () => {
    mock.timers.enable({ apis: ['Date', 'setTimeout'] });
    const pollTimes: number[] = [];
    const client = clientWith({
      getAccount: async (id: string) => new Account(id, '1'),
      prepareTransaction: async (tx: unknown) => tx,
      sendTransaction: async () => ({ status: 'PENDING', hash: 'abc123' }),
      getTransaction: async () => {
        pollTimes.push(Date.now());
        return { status: 'NOT_FOUND' };
      },
    });

    const outcome = client.registerImporter(SIGNER, IMPORTER, 1n, 100n).then(
      () => null,
      (err: Error) => err,
    );
    await flush();
    for (let elapsed = 0; elapsed < 60_000; elapsed += 1500) {
      mock.timers.tick(1500);
      await flush();
    }

    const err = await outcome;
    assert.ok(err instanceof Error, 'expected invokeAndSubmit to reject');
    assert.match(err.message, /^tx abc123 status=NOT_FOUND/);
    // One poll immediately, then one per 1500ms tick up to and including the 60s mark.
    assert.equal(pollTimes.length, 41);
    for (let i = 1; i < pollTimes.length; i++) {
      assert.equal(pollTimes[i]! - pollTimes[i - 1]!, 1500);
    }
  });
});

describe('simulate: read-method error branches', () => {
  it('throws with the method name and sim.error when the simulation fails', async () => {
    const client = clientWith({
      getAccount: async (id: string) => new Account(id, '1'),
      simulateTransaction: async () => ({ error: 'contract panicked' }),
    });
    await assert.rejects(client.getAdmin(), /^simulate get_admin failed: contract panicked$/);
  });

  it('throws a distinct message when the simulation has no return value', async () => {
    const client = clientWith({
      getAccount: async (id: string) => new Account(id, '1'),
      simulateTransaction: async () => ({ latestLedger: 1 }),
    });
    await assert.rejects(client.getAdmin(), /^simulate get_admin returned no value$/);
  });

  it('simulates from the hardcoded stand-in source account', async () => {
    const accountIds: string[] = [];
    const client = clientWith({
      getAccount: async (id: string) => {
        accountIds.push(id);
        return new Account(id, '1');
      },
      simulateTransaction: async () => ({
        result: { retval: new Address(IMPORTER).toScVal() },
      }),
    });

    assert.equal(await client.getAdmin(), IMPORTER);
    assert.deepEqual(accountIds, [SIMULATE_SOURCE]);
  });
});
