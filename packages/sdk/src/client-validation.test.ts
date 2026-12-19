import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { TariffShieldClient } from './index.js';

const VALID_CONTRACT_ID = 'CBLASRVG7NRAFP2CDPVSF4WTJBKC6L4FKT2XHR3OH7CLICUBPVQ4PBBF';

describe('TariffShieldClient constructor validation', () => {
  it('throws immediately for an empty contractId', () => {
    assert.throws(
      () => new TariffShieldClient({ contractId: '' }),
      /Invalid contractId/
    );
  });

  it('throws immediately for a malformed contractId', () => {
    assert.throws(
      () => new TariffShieldClient({ contractId: 'NOT-A-CONTRACT-ID' }),
      /Invalid contractId/
    );
  });

  it('throws immediately for a contractId with the wrong prefix', () => {
    // Same length as a real contract ID but starts with the account ('G') version byte.
    assert.throws(
      () => new TariffShieldClient({ contractId: `G${VALID_CONTRACT_ID.slice(1)}` }),
      /Invalid contractId/
    );
  });

  it('throws immediately for an empty rpcUrl', () => {
    assert.throws(
      () => new TariffShieldClient({ rpcUrl: '' }),
      /Invalid rpcUrl/
    );
  });

  it('throws immediately for a malformed rpcUrl', () => {
    assert.throws(
      () => new TariffShieldClient({ rpcUrl: 'not-a-url' }),
      /Invalid rpcUrl/
    );
  });

  it('throws immediately for an rpcUrl without an http(s) scheme', () => {
    assert.throws(
      () => new TariffShieldClient({ rpcUrl: 'ftp://soroban-testnet.stellar.org' }),
      /Invalid rpcUrl/
    );
  });

  it('accepts a valid rpcUrl and contractId', () => {
    assert.doesNotThrow(
      () =>
        new TariffShieldClient({
          rpcUrl: 'https://soroban-testnet.stellar.org',
          contractId: VALID_CONTRACT_ID,
          skipCompatibilityCheck: true,
        })
    );
  });

  it('accepts options without rpcUrl or contractId (e.g. server override / API-only usage)', () => {
    assert.doesNotThrow(() => new TariffShieldClient({}));
  });
});
