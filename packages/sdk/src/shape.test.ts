import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseAccountShape, parseCollateralHistoryShape, TariffShieldShapeError } from './index.js';

const validAccount = {
  bond_id: 7,
  collateral_balance: 100n,
  required_collateral: '250',
  reserve_balance: 0n,
  yield_accrued: 3n,
  is_clawbacked: false,
  collateral_last_updated: 1_700_000_000n,
  dispute_expires_at: 1_700_259_200n,
  pre_dispute_required: 200n,
  dispute_raised: true,
  oracle_last_updated: 1_699_999_000n,
};

describe('parseAccountShape (#548)', () => {
  it('maps a well-formed account, accepting bigint, number and decimal-string fields', () => {
    const account = parseAccountShape(validAccount);
    assert.equal(account.bondId, 7n);
    assert.equal(account.requiredCollateral, 250n);
    assert.equal(account.isClawbacked, false);
    assert.equal(account.disputeRaised, true);
  });

  it('defaults the optional dispute and oracle fields when an older build omits them', () => {
    const { dispute_expires_at, pre_dispute_required, dispute_raised, oracle_last_updated, ...required } = validAccount;
    void dispute_expires_at; void pre_dispute_required; void dispute_raised; void oracle_last_updated;
    const account = parseAccountShape(required);
    assert.equal(account.disputeExpiresAt, 0n);
    assert.equal(account.disputeRaised, false);
  });

  it('names the missing required field instead of throwing a generic TypeError', () => {
    const { collateral_balance, ...missing } = validAccount;
    void collateral_balance;
    assert.throws(
      () => parseAccountShape(missing),
      (err: unknown) =>
        err instanceof TariffShieldShapeError &&
        err.field === 'collateral_balance' &&
        err.method === 'get_account' &&
        /required field is missing/.test(err.message)
    );
  });

  it('names a field with the wrong type', () => {
    assert.throws(
      () => parseAccountShape({ ...validAccount, is_clawbacked: 'yes' }),
      (err: unknown) => err instanceof TariffShieldShapeError && err.field === 'is_clawbacked'
    );
  });

  it('rejects a non-object root with a descriptive error', () => {
    assert.throws(() => parseAccountShape(['not', 'an', 'account']), TariffShieldShapeError);
    assert.throws(() => parseAccountShape(null), /expected an object, got null/);
  });
});

describe('parseCollateralHistoryShape (#548)', () => {
  it('maps each entry to value and timestamp', () => {
    assert.deepEqual(
      parseCollateralHistoryShape([{ value: 10n, timestamp: 1n }, { value: '20', timestamp: 2 }]),
      [{ value: 10n, timestamp: 1n }, { value: 20n, timestamp: 2n }]
    );
  });

  it('names the entry index and field when a record is malformed', () => {
    assert.throws(
      () => parseCollateralHistoryShape([{ value: 10n, timestamp: 1n }, { value: 5n }]),
      (err: unknown) => err instanceof TariffShieldShapeError && err.field === 'timestamp'
    );
  });

  it('rejects a response that is not an array', () => {
    assert.throws(() => parseCollateralHistoryShape({ value: 1n }), /expected an array, got object/);
  });
});
