import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  AccountFrozenError,
  ContractError,
  ContractErrorCode,
  SdkError,
  toSdkError,
} from './errors.js';

describe('SDK typed errors', () => {
  it('maps a mocked AccountFrozen simulation failure to AccountFrozenError', () => {
    const failure =
      'simulate clawback failed: HostError: Error(Contract, #7)\n\nEvent log...';
    const err = toSdkError(failure);
    assert.ok(err instanceof AccountFrozenError);
    assert.ok(err instanceof ContractError);
    assert.ok(err instanceof SdkError);
    assert.equal(err.name, 'AccountFrozenError');
    assert.equal((err as ContractError).code, ContractErrorCode.AccountFrozen);
    assert.match(err.message, /AccountFrozen \(#7\)/);
  });

  it('maps other known contract codes to ContractError with the matching code', () => {
    const err = toSdkError('simulate deposit_collateral failed: Error(Contract, #6)');
    assert.ok(err instanceof ContractError);
    assert.ok(!(err instanceof AccountFrozenError));
    assert.equal(err.code, ContractErrorCode.CollateralBelowRequired);
  });

  it('falls back to a generic SdkError for unknown contract codes', () => {
    const err = toSdkError('simulate foo failed: Error(Contract, #999)');
    assert.ok(!(err instanceof ContractError));
    assert.equal(err.name, 'SdkError');
  });

  it('falls back to a generic SdkError for messages without a contract code', () => {
    const cause = new Error('network down');
    const err = toSdkError('send failed: timeout', cause);
    assert.ok(err instanceof SdkError);
    assert.ok(!(err instanceof ContractError));
    assert.equal(err.cause, cause);
  });
});
