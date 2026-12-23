import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { rpc } from '@stellar/stellar-sdk';
import { TariffShieldClient } from './index.js';

// Shared RPC stub (#516 will extract this into a fixtures module).
// A minimal server stub whose simulateTransaction and getAccount never get called
// during constructor-only tests.
function makeStubServer(): rpc.Server {
  return {
    getAccount: async () => { throw new Error('not called in constructor tests'); },
    simulateTransaction: async () => { throw new Error('not called in constructor tests'); },
  } as unknown as rpc.Server;
}

const CONTRACT_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4';
const NETWORK = 'Test SDF Network ; September 2015';

describe('TariffShieldClient constructor — default option handling', () => {
  it('txTimeoutSeconds defaults to 30 when omitted', () => {
    const server = makeStubServer();
    const client = new TariffShieldClient({
      server,
      contractId: CONTRACT_ID,
      networkPassphrase: NETWORK,
      skipCompatibilityCheck: true,
    });

    // txTimeoutSeconds is private; access via bracket notation for the test
    assert.equal((client as any).txTimeoutSeconds, 30);
  });

  it('a supplied opts.server is used as-is without constructing a new rpc.Server', () => {
    const server = makeStubServer();
    const client = new TariffShieldClient({
      server,
      contractId: CONTRACT_ID,
      networkPassphrase: NETWORK,
      skipCompatibilityCheck: true,
    });

    assert.strictEqual((client as any).server, server);
  });

  it('allowHttp is true when rpcUrl starts with http://', () => {
    // When rpcUrl is provided (no server), the constructor calls
    // new rpc.Server(rpcUrl, { allowHttp }). We capture what was passed by
    // inspecting the server's _serverUrl property set by the SDK.
    const client = new TariffShieldClient({
      rpcUrl: 'http://localhost:8000/soroban/rpc',
      contractId: CONTRACT_ID,
      networkPassphrase: NETWORK,
      skipCompatibilityCheck: true,
    });

    const serverUrl: string = (client as any).server?._serverUrl?.href ?? '';
    assert.ok(
      serverUrl.startsWith('http://'),
      `Expected http:// server URL, got: ${serverUrl}`,
    );
  });

  it('allowHttp is false (server uses https) when rpcUrl starts with https://', () => {
    const client = new TariffShieldClient({
      rpcUrl: 'https://soroban-testnet.stellar.org',
      contractId: CONTRACT_ID,
      networkPassphrase: NETWORK,
      skipCompatibilityCheck: true,
    });

    const serverUrl: string = (client as any).server?._serverUrl?.href ?? '';
    assert.ok(
      serverUrl.startsWith('https://'),
      `Expected https:// server URL, got: ${serverUrl}`,
    );
  });
});
