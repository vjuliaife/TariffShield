import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  Account,
  Address,
  Keypair,
  Operation,
  StrKey,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk';
import { TariffShieldClient } from './index.js';

const CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 7));
const NETWORK = 'Test SDF Network ; September 2015';
const SOURCE = Keypair.random().publicKey();

type SimResponse =
  | { result?: { retval?: xdr.ScVal } }
  | { error: string };

interface Harness {
  client: TariffShieldClient;
  simulated: Array<{ functionName: string }>;
}

/**
 * Builds a client whose RPC server is a stub. `respond` decides what simulateTransaction returns
 * for each call; the built transaction is inspected so the tests can check the contract function.
 */
function harness(
  respond: () => SimResponse,
  options: { getAccountError?: Error } = {},
): Harness {
  const simulated: Array<{ functionName: string }> = [];
  const server = {
    async getAccount(_address: string) {
      if (options.getAccountError) throw options.getAccountError;
      return new Account(SOURCE, '1');
    },
    async simulateTransaction(tx: { operations: Array<Operation> }) {
      const op = tx.operations[0] as unknown as {
        func: { invokeContract(): { functionName(): Buffer } };
      };
      simulated.push({ functionName: op.func.invokeContract().functionName().toString() });
      return respond();
    },
  };
  const client = new TariffShieldClient({
    server: server as never,
    contractId: CONTRACT_ID,
    networkPassphrase: NETWORK,
    skipCompatibilityCheck: true,
  });
  return { client, simulated };
}

const okWith = (value: unknown): (() => SimResponse) => () => ({
  result: { retval: nativeToScVal(value) },
});

const addressRetval = (address: string): (() => SimResponse) => () => ({
  result: { retval: new Address(address).toScVal() },
});

describe('TariffShieldClient.getAdmin', () => {
  it('returns the admin address from the contract', async () => {
    const admin = Keypair.random().publicKey();
    const { client, simulated } = harness(addressRetval(admin));
    assert.equal(await client.getAdmin(), admin);
    assert.deepEqual(simulated, [{ functionName: 'get_admin' }]);
  });

  it('rejects when the simulation reports an error', async () => {
    const { client } = harness(() => ({ error: 'HostError: not initialized' }));
    await assert.rejects(client.getAdmin(), /simulate get_admin failed: HostError: not initialized/);
  });

  it('rejects when the simulation returns no value', async () => {
    const { client } = harness(() => ({ result: {} }));
    await assert.rejects(client.getAdmin(), /simulate get_admin returned no value/);
  });

  it('propagates an RPC failure while loading the source account', async () => {
    const { client } = harness(addressRetval(SOURCE), { getAccountError: new Error('rpc unreachable') });
    await assert.rejects(client.getAdmin(), /rpc unreachable/);
  });
});

describe('TariffShieldClient.getSurety', () => {
  it('returns the surety address from the contract', async () => {
    const surety = Keypair.random().publicKey();
    const { client, simulated } = harness(addressRetval(surety));
    assert.equal(await client.getSurety(), surety);
    assert.deepEqual(simulated, [{ functionName: 'get_surety' }]);
  });

  it('rejects when the simulation reports an error', async () => {
    const { client } = harness(() => ({ error: 'HostError: missing surety' }));
    await assert.rejects(client.getSurety(), /simulate get_surety failed: HostError: missing surety/);
  });

  it('rejects when the simulation returns no value', async () => {
    const { client } = harness(() => ({ result: {} }));
    await assert.rejects(client.getSurety(), /simulate get_surety returned no value/);
  });

  it('propagates an RPC failure while loading the source account', async () => {
    const { client } = harness(addressRetval(SOURCE), { getAccountError: new Error('rpc unreachable') });
    await assert.rejects(client.getSurety(), /rpc unreachable/);
  });
});

describe('TariffShieldClient.getToken', () => {
  it('returns the token address from the contract', async () => {
    const token = Keypair.random().publicKey();
    const { client, simulated } = harness(addressRetval(token));
    assert.equal(await client.getToken(), token);
    assert.deepEqual(simulated, [{ functionName: 'get_token' }]);
  });

  it('rejects when the simulation reports an error', async () => {
    const { client } = harness(() => ({ error: 'HostError: token unset' }));
    await assert.rejects(client.getToken(), /simulate get_token failed: HostError: token unset/);
  });

  it('rejects when the simulation returns no value', async () => {
    const { client } = harness(() => ({ result: {} }));
    await assert.rejects(client.getToken(), /simulate get_token returned no value/);
  });

  it('propagates an RPC failure while loading the source account', async () => {
    const { client } = harness(addressRetval(SOURCE), { getAccountError: new Error('rpc unreachable') });
    await assert.rejects(client.getToken(), /rpc unreachable/);
  });
});

describe('TariffShieldClient.getCollateralHistory', () => {
  it('maps each entry to bigint value and timestamp', async () => {
    const importer = Keypair.random().publicKey();
    const { client, simulated } = harness(
      okWith([
        { value: 500n, timestamp: 1_700_000_000n },
        { value: 250n, timestamp: 1_700_086_400n },
      ]),
    );

    const history = await client.getCollateralHistory(importer);

    assert.deepEqual(history, [
      { value: 500n, timestamp: 1_700_000_000n },
      { value: 250n, timestamp: 1_700_086_400n },
    ]);
    assert.deepEqual(simulated, [{ functionName: 'get_collateral_history' }]);
  });

  it('returns an empty list when the importer has no history', async () => {
    const { client } = harness(okWith([]));
    assert.deepEqual(await client.getCollateralHistory(Keypair.random().publicKey()), []);
  });

  it('defaults a missing value or timestamp to zero', async () => {
    const { client } = harness(okWith([{ value: 9n }]));
    assert.deepEqual(await client.getCollateralHistory(Keypair.random().publicKey()), [
      { value: 9n, timestamp: 0n },
    ]);
  });

  it('rejects when the simulation reports an error', async () => {
    const { client } = harness(() => ({ error: 'HostError: unknown importer' }));
    await assert.rejects(
      client.getCollateralHistory(Keypair.random().publicKey()),
      /simulate get_collateral_history failed: HostError: unknown importer/,
    );
  });

  it('rejects when the simulation returns no value', async () => {
    const { client } = harness(() => ({ result: {} }));
    await assert.rejects(
      client.getCollateralHistory(Keypair.random().publicKey()),
      /simulate get_collateral_history returned no value/,
    );
  });

  it('propagates an RPC failure while loading the source account', async () => {
    const { client } = harness(okWith([]), { getAccountError: new Error('rpc unreachable') });
    await assert.rejects(client.getCollateralHistory(Keypair.random().publicKey()), /rpc unreachable/);
  });
});
