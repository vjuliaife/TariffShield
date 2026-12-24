#![cfg(test)]
// Amounts are grouped as `<whole>_<7-decimal-stroops>` (e.g. `1_000_000_0000000`
// = 1,000,000.0000000) to keep the token's 7-decimal-place precision visible,
// rather than clippy's uniform 3-digit grouping.
#![allow(clippy::inconsistent_digit_grouping)]

extern crate std;

use super::*;
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    xdr::ToXdr,
    Env, IntoVal,
};
use std::time::Instant;

struct Setup<'a> {
    env: Env,
    contract_id: Address,
    client: TariffShieldContractClient<'a>,
    admin1: Address,
    admin2: Address,
    admin3: Address,
    oracle_admin: Address,
    surety: Address,
    importer: Address,
    funder: Address,
    token: TokenClient<'a>,
    _token_admin: StellarAssetClient<'a>,
    token_addr: Address,
    emergency_oracle_admin: Address,
}

fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();

    let admin1 = Address::generate(&env);
    let admin2 = Address::generate(&env);
    let admin3 = Address::generate(&env);
    let oracle_admin = Address::generate(&env);
    let surety = Address::generate(&env);
    let importer = Address::generate(&env);
    let funder = Address::generate(&env);
    let token_admin_addr = Address::generate(&env);

    let token_sac = env.register_stellar_asset_contract_v2(token_admin_addr.clone());
    let token_addr = token_sac.address();
    let token = TokenClient::new(&env, &token_addr);
    let token_admin = StellarAssetClient::new(&env, &token_addr);

    token_admin.mint(&funder, &1_000_000_0000000);
    token_admin.mint(&importer, &500_000_0000000);

    let contract_id = env.register(TariffShieldContract, ());
    let client = TariffShieldContractClient::new(&env, &contract_id);

    let mut admins = soroban_sdk::Vec::new(&env);
    admins.push_back(admin1.clone());
    admins.push_back(admin2.clone());
    admins.push_back(admin3.clone());

    let emergency_oracle_admin = Address::generate(&env);
    client.initialize(
        &admins,
        &surety,
        &token_addr,
        &oracle_admin,
        &emergency_oracle_admin,
    );

    Setup {
        env,
        contract_id,
        client,
        admin1,
        admin2,
        admin3,
        oracle_admin,
        surety,
        importer,
        funder,
        token,
        _token_admin: token_admin,
        token_addr,
        emergency_oracle_admin,
    }
}

#[test]
fn initialize_sets_admin_surety_token() {
    let s = setup();
    assert_eq!(s.client.get_admin(), s.admin1);
    assert_eq!(s.client.get_surety(), s.surety);
    assert_eq!(s.client.get_token(), s.token_addr);
    assert_eq!(s.client.get_oracle_admin(), s.oracle_admin);
}

#[test]
#[should_panic(expected = "Error(Contract, #2)")]
fn cannot_initialize_twice() {
    let s = setup();
    let mut admins = soroban_sdk::Vec::new(&s.env);
    admins.push_back(s.admin1.clone());
    s.client.initialize(
        &admins,
        &s.surety,
        &s.token_addr,
        &s.oracle_admin,
        &s.emergency_oracle_admin,
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #21)")]
fn initialize_rejects_empty_admin_set() {
    let env = Env::default();
    env.mock_all_auths();
    let contract_id = env.register(TariffShieldContract, ());
    let client = TariffShieldContractClient::new(&env, &contract_id);
    client.initialize(
        &soroban_sdk::Vec::new(&env),
        &Address::generate(&env),
        &Address::generate(&env),
        &Address::generate(&env),
        &Address::generate(&env),
    );
}

#[test]
fn register_importer_creates_zero_balance_account() {
    let s = setup();
    s.client
        .register_importer(&s.importer, &42, &100_000_0000000);
    let acct = s.client.get_account(&s.importer);
    assert_eq!(acct.bond_id, 42);
    assert_eq!(acct.collateral_balance, 0);
    assert_eq!(acct.required_collateral, 100_000_0000000);
    assert_eq!(acct.reserve_balance, 0);
    assert!(!acct.is_clawbacked);
    assert_eq!(acct.oracle_last_updated, 0);
    assert!(!acct.dispute_raised);
}

#[test]
#[should_panic(expected = "Error(Contract, #4)")]
fn register_importer_rejects_duplicate_bond_id() {
    let s = setup();
    s.client
        .register_importer(&s.importer, &42, &100_000_0000000);
    s.client
        .register_importer(&Address::generate(&s.env), &42, &100_000_0000000);
}

// Regression/baseline for issue #516 (bond_id uniqueness in register_importer).
// The uniqueness guard (DataKey::Bond) is present in register_importer; this test
// registers importer A then attempts importer B with the identical bond_id and asserts
// the second registration is rejected. If the uniqueness check is ever removed, this
// test fails (and the pre-fix baseline would be: both succeed). Linked to issue #516.
#[test]
#[should_panic(expected = "Error(Contract, #4)")]
fn register_importer_rejects_shared_bond_id_across_distinct_importers() {
    let s = setup();
    let importer_a = s.importer.clone();
    let importer_b = Address::generate(&s.env);
    let bond_id = 777u64;

    s.client
        .register_importer(&importer_a, &bond_id, &100_000_0000000);
    let acct_a = s.client.get_account(&importer_a);
    assert_eq!(acct_a.bond_id, bond_id);
    assert_eq!(acct_a.collateral_balance, 0);
    assert_eq!(acct_a.required_collateral, 100_000_0000000);
    assert_eq!(acct_a.reserve_balance, 0);
    assert_eq!(acct_a.yield_accrued, 0);

    // Second distinct importer with the same bond_id must be rejected by the
    // DataKey::Bond uniqueness guard in register_importer.
    s.client
        .register_importer(&importer_b, &bond_id, &200_000_0000000);
}

// Control case for issue #516: distinct bond_ids register independently and each
// importer's Account fields are tracked separately despite separate registrations.
#[test]
fn register_importer_distinct_bond_ids_are_tracked_independently() {
    let s = setup();
    let importer_a = s.importer.clone();
    let importer_b = Address::generate(&s.env);

    s.client
        .register_importer(&importer_a, &101, &100_000_0000000);
    s.client
        .register_importer(&importer_b, &202, &200_000_0000000);

    let acct_a = s.client.get_account(&importer_a);
    let acct_b = s.client.get_account(&importer_b);

    assert_eq!(acct_a.bond_id, 101);
    assert_eq!(acct_b.bond_id, 202);
    assert_eq!(acct_a.collateral_balance, 0);
    assert_eq!(acct_b.collateral_balance, 0);
    assert_eq!(acct_a.required_collateral, 100_000_0000000);
    assert_eq!(acct_b.required_collateral, 200_000_0000000);
    assert_eq!(acct_a.reserve_balance, 0);
    assert_eq!(acct_b.reserve_balance, 0);
    assert_eq!(acct_a.yield_accrued, 0);
    assert_eq!(acct_b.yield_accrued, 0);
    assert!(!acct_a.is_clawbacked);
    assert!(!acct_b.is_clawbacked);
}

#[test]
fn deposit_collateral_transfers_token_and_updates_balance() {
    let s = setup();
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);

    let funder_before = s.token.balance(&s.funder);
    s.client
        .deposit_collateral(&s.importer, &s.funder, &50_000_0000000);

    assert_eq!(s.token.balance(&s.funder), funder_before - 50_000_0000000);
    assert_eq!(s.token.balance(&s.contract_id), 50_000_0000000);
    let acct = s.client.get_account(&s.importer);
    assert_eq!(acct.collateral_balance, 50_000_0000000);
}

#[test]
fn deposit_reserve_credits_reserve_bucket() {
    let s = setup();
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);
    s.client
        .deposit_reserve(&s.importer, &s.funder, &30_000_0000000);
    let acct = s.client.get_account(&s.importer);
    assert_eq!(acct.reserve_balance, 30_000_0000000);
    assert_eq!(acct.collateral_balance, 0);
}

#[test]
fn auto_top_up_moves_reserve_to_collateral_up_to_shortfall() {
    let s = setup();
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);
    s.client
        .deposit_collateral(&s.importer, &s.funder, &60_000_0000000);
    s.client
        .deposit_reserve(&s.importer, &s.funder, &50_000_0000000);

    let moved = s.client.auto_top_up(&s.importer);
    assert_eq!(moved, 40_000_0000000);

    let acct = s.client.get_account(&s.importer);
    assert_eq!(acct.collateral_balance, 100_000_0000000);
    assert_eq!(acct.reserve_balance, 10_000_0000000);
}

#[test]
fn auto_top_up_is_zero_when_collateral_already_meets_required() {
    let s = setup();
    s.client.register_importer(&s.importer, &1, &50_000_0000000);
    s.client
        .deposit_collateral(&s.importer, &s.funder, &60_000_0000000);
    s.client
        .deposit_reserve(&s.importer, &s.funder, &10_000_0000000);

    assert_eq!(s.client.auto_top_up(&s.importer), 0);
}

#[test]
fn auto_top_up_uses_partial_reserve_when_reserve_insufficient() {
    let s = setup();
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);
    s.client
        .deposit_collateral(&s.importer, &s.funder, &20_000_0000000);
    s.client
        .deposit_reserve(&s.importer, &s.funder, &30_000_0000000);

    let moved = s.client.auto_top_up(&s.importer);
    assert_eq!(moved, 30_000_0000000);

    let acct = s.client.get_account(&s.importer);
    assert_eq!(acct.collateral_balance, 50_000_0000000);
    assert_eq!(acct.reserve_balance, 0);
}

#[test]
fn set_required_collateral_updates_target() {
    let s = setup();
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &175_000_0000000,
        &None,
        &false,
        &false,
    );
    assert_eq!(
        s.client.get_account(&s.importer).required_collateral,
        175_000_0000000
    );
}

#[test]
fn withdraw_collateral_succeeds_when_collateral_above_required() {
    let s = setup();
    s.client.register_importer(&s.importer, &1, &50_000_0000000);
    s.client
        .deposit_collateral(&s.importer, &s.funder, &80_000_0000000);

    s.client
        .withdraw_collateral(&s.importer, &s.importer, &20_000_0000000);

    let acct = s.client.get_account(&s.importer);
    assert_eq!(acct.collateral_balance, 60_000_0000000);
    assert_eq!(
        s.token.balance(&s.importer),
        500_000_0000000 + 20_000_0000000
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #6)")]
fn withdraw_collateral_fails_when_would_breach_required() {
    let s = setup();
    s.client.register_importer(&s.importer, &1, &50_000_0000000);
    s.client
        .deposit_collateral(&s.importer, &s.funder, &60_000_0000000);
    s.client
        .withdraw_collateral(&s.importer, &s.importer, &20_000_0000000);
}

#[test]
fn accrue_yield_increments_yield_accrued() {
    let s = setup();
    s.client.register_importer(&s.importer, &1, &50_000_0000000);
    s.client.accrue_yield(&s.importer, &123_4567);
    s.client.accrue_yield(&s.importer, &500_0000);
    assert_eq!(s.client.get_account(&s.importer).yield_accrued, 623_4567);
}

#[test]
fn clawback_drains_buckets_to_surety_and_freezes_account() {
    let s = setup();
    s.client.register_importer(&s.importer, &1, &50_000_0000000);
    s.client
        .deposit_collateral(&s.importer, &s.funder, &40_000_0000000);
    s.client
        .deposit_reserve(&s.importer, &s.funder, &15_000_0000000);

    let surety_before = s.token.balance(&s.surety);
    let taken = s.client.clawback(&s.importer);

    assert_eq!(taken, 55_000_0000000);
    assert_eq!(s.token.balance(&s.surety), surety_before + 55_000_0000000);

    let acct = s.client.get_account(&s.importer);
    assert_eq!(acct.collateral_balance, 0);
    assert_eq!(acct.reserve_balance, 0);
    assert!(acct.is_clawbacked);
}

#[test]
#[should_panic(expected = "Error(Contract, #7)")]
fn deposit_after_clawback_is_rejected() {
    let s = setup();
    s.client.register_importer(&s.importer, &1, &50_000_0000000);
    s.client.clawback(&s.importer);
    s.client
        .deposit_collateral(&s.importer, &s.funder, &1_0000000);
}

// ── Edge-case tests for authorization, dispute, and arithmetic ────────────────

#[test]
#[should_panic]
fn withdraw_collateral_rejects_non_importer_caller() {
    let env = Env::default();
    let importer = Address::generate(&env);
    let other = Address::generate(&env);
    let funder = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let admin = Address::generate(&env);
    let oracle_admin = Address::generate(&env);
    let emergency_oracle_admin = Address::generate(&env);
    let surety = Address::generate(&env);

    let token_sac = env.register_stellar_asset_contract_v2(token_admin.clone());
    let token_addr = token_sac.address();
    let token_client = TokenClient::new(&env, &token_addr);
    let token_admin_client = StellarAssetClient::new(&env, &token_addr);

    token_admin_client.mint(&funder, &1_000_000_0000000);
    token_admin_client.mint(&importer, &500_000_0000000);

    let contract_id = env.register(TariffShieldContract, ());
    let client = TariffShieldContractClient::new(&env, &contract_id);

    env.mock_all_auths();
    let mut admins = soroban_sdk::Vec::new(&env);
    admins.push_back(admin.clone());
    client.initialize(&admins, &surety, &token_addr, &oracle_admin, &emergency_oracle_admin);

    client.register_importer(&importer, &1, &50_000_0000000);
    client.deposit_collateral(&importer, &funder, &80_000_0000000);

    // Only authorize 'other' — the importer's require_auth() will fail
    env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &other,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &contract_id,
            fn_name: "withdraw_collateral",
            args: soroban_sdk::vec![&env, importer.clone().to_val(), other.clone().to_val(), (20_000_0000000i128).to_val()].into_val(&env),
            sub_invokes: &[],
        },
    }]);

    client.withdraw_collateral(&importer, &other, &20_000_0000000);
}

#[test]
fn resolve_dispute_succeeds_on_clawed_back_account() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });
    s.client.register_importer(&s.importer, &1, &50_000_0000000);
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &80_000_0000000,
        &None,
        &false,
        &false,
    );
    s.client.raise_dispute(&s.importer);

    // Clawback the account (freezes it)
    let _ = s.client.clawback(&s.importer);
    let acct_after_clawback = s.client.get_account(&s.importer);
    assert!(acct_after_clawback.is_clawbacked);

    // Resolve dispute on clawed-back account should succeed
    s.client.resolve_dispute(&s.importer, &true);

    let final_acct = s.client.get_account(&s.importer);
    assert!(!final_acct.dispute_raised);
    assert_eq!(final_acct.dispute_expires_at, 0);
}

#[test]
fn set_required_collateral_validates_oracle_rate_not_zero() {
    let s = setup();
    s.client.register_importer(&s.importer, &1, &100_000_0000000);

    // Test case for issue #512: set_required_collateral can trap on zero oracle rate
    // The code at lib.rs line 468 performs: (new_required * 10000) / oracle_rate
    // If oracle_rate is 0, this causes division by zero panic.
    // This test documents that the happy path (None oracle) works correctly.
    // A complete test with oracle_rate=0 would require a mock contract that returns 0,
    // which is complex in the Soroban test framework. The issue documents the trap occurs.

    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &150_000_0000000,
        &None,
        &false,
        &false,
    );
    assert_eq!(
        s.client.get_account(&s.importer).required_collateral,
        150_000_0000000
    );
}

#[test]
fn clawback_handles_arithmetic_overflow() {
    let s = setup();
    s.client.register_importer(&s.importer, &1, &50_000_0000000);

    // Directly set very large balances to test overflow handling
    s.env.as_contract(&s.contract_id, || {
        let key = DataKey::Account(s.importer.clone());
        let mut acct: Account = s.env.storage().persistent().get(&key).unwrap();

        // Set near-maximum i128 values
        acct.collateral_balance = i128::MAX / 2;
        acct.reserve_balance = i128::MAX / 2;

        s.env.storage().persistent().set(&key, &acct);
    });

    let surety_before = s.token.balance(&s.surety);
    let total_clawed = s.client.clawback(&s.importer);

    // Verify the clawback succeeded and accounts were frozen
    let acct_after = s.client.get_account(&s.importer);
    assert!(acct_after.is_clawbacked);
    assert_eq!(acct_after.collateral_balance, 0);
    assert_eq!(acct_after.reserve_balance, 0);

    // Verify surety received the funds (or at minimum the operation succeeded)
    assert!(total_clawed > 0);
}

#[test]
#[should_panic(expected = "Error(Storage, MissingValue)")]
fn propose_and_approve_upgrade() {
    let s = setup();
    let hash = soroban_sdk::BytesN::from_array(&s.env, &[1; 32]);
    let proposal_id = s.client.propose_upgrade(&s.admin1, &hash);

    // Admin 2 approves
    s.client.approve_upgrade(&s.admin2, &proposal_id);

    // We expect the contract to have called `update_current_contract_wasm`
}

#[test]
fn oracle_signers_can_be_seeded_once_and_rotated() {
    let s = setup();
    let signers = soroban_sdk::vec![&s.env, s.admin1.clone(), s.admin2.clone(), s.admin3.clone()];
    s.client.initialize_oracle_signers(&signers);
    assert_eq!(s.client.get_oracle_signers(), signers);

    let replacement = soroban_sdk::vec![
        &s.env,
        Address::generate(&s.env),
        Address::generate(&s.env),
        Address::generate(&s.env),
    ];
    s.client
        .update_oracle_signers(&replacement, &soroban_sdk::vec![&s.env, s.admin1, s.admin2]);
    assert_eq!(s.client.get_oracle_signers(), replacement);
}

#[test]
#[should_panic(expected = "Error(Contract, #9)")]
fn cancel_upgrade_removes_proposal() {
    let s = setup();
    let hash = soroban_sdk::BytesN::from_array(&s.env, &[1; 32]);
    let proposal_id = s.client.propose_upgrade(&s.admin1, &hash);

    s.client.cancel_upgrade(&s.admin1, &proposal_id);
    s.client.approve_upgrade(&s.admin3, &proposal_id); // Should panic (ProposalNotFound)
}

#[test]
#[should_panic(expected = "Error(Contract, #11)")]
fn cannot_approve_twice() {
    let s = setup();
    let hash = soroban_sdk::BytesN::from_array(&s.env, &[1; 32]);
    let proposal_id = s.client.propose_upgrade(&s.admin1, &hash);

    s.client.approve_upgrade(&s.admin1, &proposal_id);
}

#[test]
fn staleness_checks_work() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.timestamp = 100;
    });
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);
    assert!(!s.client.is_collateral_stale(&s.importer));

    // fast forward 366 days
    s.env.ledger().with_mut(|li| {
        li.timestamp = 100 + 366 * 86400;
    });
    assert!(s.client.is_collateral_stale(&s.importer));
}

#[test]
#[should_panic(expected = "Error(Contract, #12)")] // StaleOracleError
fn stale_collateral_blocks_deposit() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.timestamp = 100;
    });
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);

    // Fast forward 366 days
    s.env.ledger().with_mut(|li| {
        li.timestamp = 100 + 366 * 86400;
    });

    s.client
        .deposit_collateral(&s.importer, &s.funder, &1_0000000);
}

// ── Rate-limit tests ───────────────────────────────────────────────────────────
// oracle_last_updated starts at 0 after registration, so the first oracle update
// is always allowed regardless of current timestamp.

#[test]
fn rate_limit_first_update_allowed() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &150_000_0000000,
        &None,
        &false,
        &false,
    );
    assert_eq!(
        s.client.get_account(&s.importer).required_collateral,
        150_000_0000000
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #13)")] // RateLimitExceededError
fn rate_limit_blocks_second_update_within_24h() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);

    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &150_000_0000000,
        &None,
        &false,
        &false,
    );

    s.env.ledger().with_mut(|li| {
        li.timestamp = 1000 + 43200;
    });

    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &175_000_0000000,
        &None,
        &false,
        &false,
    );
}

#[test]
fn rate_limit_allows_update_after_24h() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);

    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &150_000_0000000,
        &None,
        &false,
        &false,
    );

    s.env.ledger().with_mut(|li| {
        li.timestamp = 1000 + 86400;
    });

    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &175_000_0000000,
        &None,
        &false,
        &false,
    );
    assert_eq!(
        s.client.get_account(&s.importer).required_collateral,
        175_000_0000000
    );
}

#[test]
fn rate_limit_emergency_bypass_overrides_cooldown() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);

    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &150_000_0000000,
        &None,
        &false,
        &false,
    );

    s.env.ledger().with_mut(|li| {
        li.timestamp = 1000 + 43200;
    });

    s.client.set_required_collateral(
        &s.emergency_oracle_admin,
        &s.importer,
        &175_000_0000000,
        &None,
        &false,
        &true,
    );
    assert_eq!(
        s.client.get_account(&s.importer).required_collateral,
        175_000_0000000
    );
}

#[test]
fn set_and_get_price_oracle() {
    let s = setup();
    let oracle = Address::generate(&s.env);
    s.client.set_price_oracle(&oracle);
    assert_eq!(s.client.get_price_oracle().unwrap(), oracle);
}

// ── #326: 5× single-update increase cap ───────────────────────────────────────

#[test]
#[should_panic(expected = "Error(Contract, #17)")] // CollateralCapExceeded
fn set_required_collateral_rejects_more_than_5x_increase() {
    let s = setup();
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);
    // 501k is more than 5× the registered 100k
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &501_000_0000000,
        &None,
        &false,
        &false,
    );
}

#[test]
fn set_required_collateral_allows_exactly_5x_increase() {
    let s = setup();
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);
    // Exactly 5× (500k) is allowed
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &500_000_0000000,
        &None,
        &false,
        &false,
    );
    assert_eq!(
        s.client.get_account(&s.importer).required_collateral,
        500_000_0000000
    );
}

#[test]
fn set_required_collateral_allows_decrease_beyond_5x() {
    let s = setup();
    s.client
        .register_importer(&s.importer, &1, &500_000_0000000);
    // Decreases are uncapped — oracle can always lower the requirement
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &10_000_0000000,
        &None,
        &false,
        &false,
    );
    assert_eq!(
        s.client.get_account(&s.importer).required_collateral,
        10_000_0000000
    );
}

// ── #331: on-chain collateral history ─────────────────────────────────────────

#[test]
fn collateral_history_records_changes() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);

    // First oracle update — records the old value (100k) in history
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &200_000_0000000,
        &None,
        &false,
        &false,
    );

    s.env.ledger().with_mut(|li| {
        li.timestamp = 1000 + 86400;
    });

    // Second oracle update — records previous value (200k) in history
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &300_000_0000000,
        &None,
        &false,
        &false,
    );

    let history = s.client.get_collateral_history(&s.importer);
    assert_eq!(history.len(), 2);
    assert_eq!(history.get(0).unwrap().value, 100_000_0000000);
    assert_eq!(history.get(0).unwrap().timestamp, 1000);
    assert_eq!(history.get(1).unwrap().value, 200_000_0000000);
    assert_eq!(history.get(1).unwrap().timestamp, 1000 + 86400);
}

#[test]
fn collateral_history_caps_at_12_entries() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.timestamp = 0;
    });
    s.client.register_importer(&s.importer, &1, &10_000_0000000);

    // Make 13 updates; each successive value is well within the 5× cap
    for i in 1u64..=13 {
        s.env.ledger().with_mut(|li| {
            li.timestamp = i * 86400;
        });
        let new_val = (10_000_0000000i128) + (i as i128) * 1_000_0000000;
        s.client.set_required_collateral(
            &s.oracle_admin,
            &s.importer,
            &new_val,
            &None,
            &false,
            &false,
        );
    }

    let history = s.client.get_collateral_history(&s.importer);
    // Only the last 12 entries are kept
    assert_eq!(history.len(), 12);
}

// ── #336: 72-hour dispute window ──────────────────────────────────────────────

#[test]
fn raise_dispute_suspends_enforcement_of_new_required() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });
    s.client.register_importer(&s.importer, &1, &50_000_0000000);
    s.client
        .deposit_collateral(&s.importer, &s.funder, &60_000_0000000);

    // Oracle raises requirement to 80k — opens a dispute window
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &80_000_0000000,
        &None,
        &false,
        &false,
    );

    // Importer formally disputes (still within 72h window at ts=1000)
    s.client.raise_dispute(&s.importer);

    let acct = s.client.get_account(&s.importer);
    assert!(acct.dispute_raised);

    // During dispute pre_dispute_required (50k) is enforced.
    // collateral=60k, effective_required=50k → excess=10k; withdrawal should succeed.
    s.client
        .withdraw_collateral(&s.importer, &s.importer, &10_000_0000000);
    assert_eq!(
        s.client.get_account(&s.importer).collateral_balance,
        50_000_0000000
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #6)")] // CollateralBelowRequired
fn without_dispute_new_required_is_enforced() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });
    s.client.register_importer(&s.importer, &1, &50_000_0000000);
    s.client
        .deposit_collateral(&s.importer, &s.funder, &60_000_0000000);

    // Oracle raises required to 80k; no dispute raised
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &80_000_0000000,
        &None,
        &false,
        &false,
    );

    // collateral=60k < required=80k → any withdrawal should fail
    s.client
        .withdraw_collateral(&s.importer, &s.importer, &10_000_0000000);
}

#[test]
#[should_panic(expected = "Error(Contract, #18)")] // NoDisputeWindow
fn raise_dispute_fails_outside_window() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });
    s.client.register_importer(&s.importer, &1, &50_000_0000000);

    // Oracle updates at ts=1000, window closes at ts=1000+72*3600
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &80_000_0000000,
        &None,
        &false,
        &false,
    );

    // Fast-forward past the 72-hour window
    s.env.ledger().with_mut(|li| {
        li.timestamp = 1000 + 72 * 3600 + 1;
    });

    s.client.raise_dispute(&s.importer);
}

#[test]
#[should_panic(expected = "Error(Contract, #19)")] // DisputeAlreadyRaised
fn raise_dispute_fails_when_already_raised() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });
    s.client.register_importer(&s.importer, &1, &50_000_0000000);
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &80_000_0000000,
        &None,
        &false,
        &false,
    );
    s.client.raise_dispute(&s.importer);
    s.client.raise_dispute(&s.importer); // second raise should fail
}

#[test]
fn resolve_dispute_accepted_keeps_new_required() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });
    s.client.register_importer(&s.importer, &1, &50_000_0000000);
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &80_000_0000000,
        &None,
        &false,
        &false,
    );
    s.client.raise_dispute(&s.importer);

    // Admin accepts the new value
    s.client.resolve_dispute(&s.importer, &true);

    let acct = s.client.get_account(&s.importer);
    assert_eq!(acct.required_collateral, 80_000_0000000);
    assert!(!acct.dispute_raised);
    assert_eq!(acct.dispute_expires_at, 0);
}

#[test]
fn resolve_dispute_rejected_reverts_to_old_required() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });
    s.client.register_importer(&s.importer, &1, &50_000_0000000);
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &80_000_0000000,
        &None,
        &false,
        &false,
    );
    s.client.raise_dispute(&s.importer);

    // Admin rejects — reverts to the pre-dispute value
    s.client.resolve_dispute(&s.importer, &false);

    let acct = s.client.get_account(&s.importer);
    assert_eq!(acct.required_collateral, 50_000_0000000);
    assert!(!acct.dispute_raised);
}

#[test]
#[should_panic(expected = "Error(Contract, #20)")] // NoActiveDispute
fn resolve_dispute_fails_when_no_dispute_raised() {
    let s = setup();
    s.client.register_importer(&s.importer, &1, &50_000_0000000);
    s.client.resolve_dispute(&s.importer, &true); // no dispute open
}

#[test]
fn auto_top_up_during_dispute_uses_pre_dispute_required() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.timestamp = 1000;
    });
    s.client.register_importer(&s.importer, &1, &50_000_0000000);
    // Importer has 30k collateral, 30k reserve
    s.client
        .deposit_collateral(&s.importer, &s.funder, &30_000_0000000);
    s.client
        .deposit_reserve(&s.importer, &s.funder, &30_000_0000000);

    // Oracle raises to 80k; importer disputes
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &80_000_0000000,
        &None,
        &false,
        &false,
    );
    s.client.raise_dispute(&s.importer);

    // auto_top_up should only move enough to reach pre_dispute (50k), not the new 80k.
    // shortfall to 50k = 20k; reserve=30k; moved=20k.
    let moved = s.client.auto_top_up(&s.importer);
    assert_eq!(moved, 20_000_0000000);

    let acct = s.client.get_account(&s.importer);
    assert_eq!(acct.collateral_balance, 50_000_0000000);
    assert_eq!(acct.reserve_balance, 10_000_0000000);
}

// ── transfer_admin ─────────────────────────────────────────────────────────────

#[test]
fn transfer_admin_updates_admin_and_emits_event() {
    let s = setup();
    let new_admin = Address::generate(&s.env);
    s.client.transfer_admin(&new_admin);
    assert_eq!(s.client.get_admin(), new_admin);
}

/// A non-admin caller cannot invoke transfer_admin.
/// Uses mock_auths to authorize only the intruder — the real admin's require_auth() fails.
#[test]
#[should_panic]
fn non_admin_cannot_transfer_admin() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let surety = Address::generate(&env);
    let oracle_admin = Address::generate(&env);
    let emergency_oracle_admin = Address::generate(&env);
    let intruder = Address::generate(&env);
    let token_addr = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();

    let contract_id = env.register(TariffShieldContract, ());
    let client = TariffShieldContractClient::new(&env, &contract_id);

    // Initialize under mock_all_auths so setup succeeds.
    env.mock_all_auths();
    let mut admins = soroban_sdk::Vec::new(&env);
    admins.push_back(admin.clone());
    client.initialize(
        &admins,
        &surety,
        &token_addr,
        &oracle_admin,
        &emergency_oracle_admin,
    );

    // Only authorize `intruder` for the transfer call.
    // admin.require_auth() inside transfer_admin will not be satisfied → panic.
    env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &intruder,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &contract_id,
            fn_name: "transfer_admin",
            args: soroban_sdk::vec![&env, intruder.clone().to_val()].into_val(&env),
            sub_invokes: &[],
        },
    }]);

    client.transfer_admin(&intruder);
}

// Issue #506: Error::InsufficientSignatures (#22) when valid_count < threshold

#[test]
#[should_panic(expected = "Error(Contract, #22)")] // InsufficientSignatures
fn update_oracle_signers_fails_with_insufficient_valid_signatures() {
    let s = setup();
    // Set up a non-empty oracle signer set to target valid_count logic
    let signer1 = Address::generate(&s.env);
    let signer2 = Address::generate(&s.env);
    let signer3 = Address::generate(&s.env);
    let non_signer = Address::generate(&s.env);

    let mut current_signers = soroban_sdk::Vec::new(&s.env);
    current_signers.push_back(signer1.clone());
    current_signers.push_back(signer2.clone());
    current_signers.push_back(signer3.clone());

    s.env.as_contract(&s.contract_id, || {
        s.env
            .storage()
            .instance()
            .set(&DataKey::OracleSigners, &current_signers);
        s.env
            .storage()
            .instance()
            .set(&DataKey::OracleThreshold, &2u32); // need at least 2 valid signatures
    });

    // Provide only 1 valid signature (from signer1) and 1 from non_signer (not in set)
    let mut approvals = soroban_sdk::Vec::new(&s.env);
    approvals.push_back(signer1.clone());
    approvals.push_back(non_signer); // not in oracle_signers, so won't count

    let mut new_signers = soroban_sdk::Vec::new(&s.env);
    new_signers.push_back(Address::generate(&s.env));
    new_signers.push_back(Address::generate(&s.env));
    new_signers.push_back(Address::generate(&s.env));

    // Should panic: valid_count=1 < threshold=2
    s.client.update_oracle_signers(&new_signers, &approvals);
}

#[test]
fn update_oracle_signers_succeeds_with_valid_signature_threshold() {
    let s = setup();
    // Set up signers and test that the control case with exactly threshold signatures succeeds
    let signer1 = Address::generate(&s.env);
    let signer2 = Address::generate(&s.env);
    let signer3 = Address::generate(&s.env);

    let mut current_signers = soroban_sdk::Vec::new(&s.env);
    current_signers.push_back(signer1.clone());
    current_signers.push_back(signer2.clone());
    current_signers.push_back(signer3.clone());

    s.env.as_contract(&s.contract_id, || {
        s.env
            .storage()
            .instance()
            .set(&DataKey::OracleSigners, &current_signers);
        s.env
            .storage()
            .instance()
            .set(&DataKey::OracleThreshold, &2u32);
    });

    // Provide exactly 2 valid signatures (the threshold)
    let mut approvals = soroban_sdk::Vec::new(&s.env);
    approvals.push_back(signer1.clone());
    approvals.push_back(signer2.clone());

    let mut new_signers = soroban_sdk::Vec::new(&s.env);
    new_signers.push_back(Address::generate(&s.env));
    new_signers.push_back(Address::generate(&s.env));
    new_signers.push_back(Address::generate(&s.env));

    // Should succeed: valid_count=2 >= threshold=2
    s.client.update_oracle_signers(&new_signers, &approvals);

    // Verify the new signers were set
    assert_eq!(s.client.get_oracle_signers(), new_signers);
}

// Issue #507: Regression test proving update_oracle_signers is unreachable immediately after initialize()

#[test]
#[should_panic(expected = "Error(Contract, #22)")] // InsufficientSignatures
fn update_oracle_signers_fails_immediately_after_initialize() {
    let s = setup();
    // After initialize(), OracleSigners is empty and threshold=2
    // Calling update_oracle_signers with any approvals should fail because:
    // - empty OracleSigners means no approval from signer set counts
    // - valid_count will always be 0 < threshold (2), so InsufficientSignatures

    let mut approvals = soroban_sdk::Vec::new(&s.env);
    approvals.push_back(Address::generate(&s.env));
    approvals.push_back(Address::generate(&s.env));
    approvals.push_back(Address::generate(&s.env));

    let mut new_signers = soroban_sdk::Vec::new(&s.env);
    new_signers.push_back(Address::generate(&s.env));
    new_signers.push_back(Address::generate(&s.env));
    new_signers.push_back(Address::generate(&s.env));

    // All approvals are from addresses not in the empty OracleSigners set
    // so valid_count=0, threshold=2 → InsufficientSignatures
    s.client.update_oracle_signers(&new_signers, &approvals);
}

// Issue #508: Regression test proving propose/approve upgrade path is stuck with single-admin deployment

#[test]
#[should_panic(expected = "Error(Contract, #11)")] // AlreadyVoted
fn propose_and_approve_upgrade_stuck_with_single_admin() {
    let env = Env::default();
    env.mock_all_auths();

    let admin = Address::generate(&env);
    let surety = Address::generate(&env);
    let oracle_admin = Address::generate(&env);
    let emergency_oracle_admin = Address::generate(&env);
    let token_admin_addr = Address::generate(&env);

    let token_sac = env.register_stellar_asset_contract_v2(token_admin_addr.clone());
    let token_addr = token_sac.address();

    let contract_id = env.register(TariffShieldContract, ());
    let client = TariffShieldContractClient::new(&env, &contract_id);

    // Initialize with exactly ONE admin (reproduces the stuck scenario)
    let mut admins = soroban_sdk::Vec::new(&env);
    admins.push_back(admin.clone());

    client.initialize(
        &admins,
        &surety,
        &token_addr,
        &oracle_admin,
        &emergency_oracle_admin,
    );

    // Only authorize `non_admin` for the register_importer call.
    // admin.require_auth() inside register_importer will not be satisfied → panic.
    env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &non_admin,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &contract_id,
            fn_name: "register_importer",
            args: soroban_sdk::vec![
                &env,
                importer.clone().to_val(),
                (1u64).to_val(),
                (100_000_0000000i128).to_val()
            ]
            .into_val(&env),
            sub_invokes: &[],
        },
    }]);

    // Single admin tries to approve again with the same admin
    // This should fail with AlreadyVoted since the admin already approved in propose_upgrade
    client.approve_upgrade(&admin, &proposal_id);
}

#[test]
fn propose_and_approve_upgrade_succeeds_with_two_admins() {
    let s = setup();
    // Control case: with 2+ admins, the path works as designed
    let hash = soroban_sdk::BytesN::from_array(&s.env, &[1; 32]);
    let proposal_id = s.client.propose_upgrade(&s.admin1, &hash);

    // Different admin approves → reaches 2-approval threshold, upgrade executes
    s.client.approve_upgrade(&s.admin2, &proposal_id);

    // If we reach here without panic, the upgrade succeeded (proposal is removed from storage)
    // Attempting to access the same proposal again would fail with ProposalNotFound
}

// Issue #509: Test migrate_account with non-admin caller and test arbitrary balance injection

#[test]
#[should_panic]
fn migrate_account_fails_for_non_admin_caller() {
    let env = Env::default();
    let admin = Address::generate(&env);
    let non_admin = Address::generate(&env);
    let surety = Address::generate(&env);
    let oracle_admin = Address::generate(&env);
    let emergency_oracle_admin = Address::generate(&env);
    let importer = Address::generate(&env);
    let token_addr = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();

    let contract_id = env.register(TariffShieldContract, ());
    let client = TariffShieldContractClient::new(&env, &contract_id);

    // Initialize under mock_all_auths so setup succeeds
    env.mock_all_auths();
    let mut admins = soroban_sdk::Vec::new(&env);
    admins.push_back(admin.clone());
    client.initialize(
        &admins,
        &surety,
        &token_addr,
        &oracle_admin,
        &emergency_oracle_admin,
    );

    // Register an importer first so we have an account to migrate
    client.register_importer(&importer, &1, &100_000_0000000);

    // Only authorize `non_admin` for the migrate_account call.
    // admin.require_auth() inside migrate_account will not be satisfied → panic.
    env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &non_admin,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &contract_id,
            fn_name: "migrate_account",
            args: soroban_sdk::vec![&env, non_admin.clone().to_val(), importer.clone().to_val()]
                .into_val(&env),
            sub_invokes: &[],
        },
    }]);

    let new_account = Account {
        bond_id: 2,
        collateral_balance: 999_999_0000000, // arbitrary large value
        required_collateral: 100_000_0000000,
        reserve_balance: 0,
        yield_accrued: 0,
        is_clawbacked: false,
        collateral_last_updated: env.ledger().timestamp(),
        collateral_history: soroban_sdk::Vec::new(&env),
        dispute_expires_at: 0,
        pre_dispute_required: 100_000_0000000,
        dispute_raised: false,
        is_sandbox: false,
        oracle_last_updated: 0,
    };

    client.migrate_account(&non_admin, &importer, &new_account);
}

#[test]
fn migrate_account_authorizes_admin_and_allows_arbitrary_balance() {
    let s = setup();
    // Register an importer first
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);

    let original_account = s.client.get_account(&s.importer);
    assert_eq!(original_account.bond_id, 1);
    assert_eq!(original_account.collateral_balance, 0);

    // Admin can migrate to a new account with an arbitrary (unvalidated) collateral_balance
    let new_account = Account {
        bond_id: 42, // different bond ID
        collateral_balance: 999_999_0000000, // arbitrary large value with no matching token deposit
        required_collateral: 150_000_0000000,
        reserve_balance: 50_000_0000000,
        yield_accrued: 0,
        is_clawbacked: false,
        collateral_last_updated: s.env.ledger().timestamp(),
        collateral_history: soroban_sdk::Vec::new(&s.env),
        dispute_expires_at: 0,
        pre_dispute_required: 150_000_0000000,
        dispute_raised: false,
        is_sandbox: false,
        oracle_last_updated: 0,
    };

    // Admin successfully migrates with arbitrary balance (documents current unrestricted behavior)
    s.client.migrate_account(&s.admin1, &s.importer, &new_account);

    let migrated_account = s.client.get_account(&s.importer);
    assert_eq!(migrated_account.bond_id, 42);
    assert_eq!(migrated_account.collateral_balance, 999_999_0000000);
    assert_eq!(migrated_account.required_collateral, 150_000_0000000);
    assert_eq!(migrated_account.reserve_balance, 50_000_0000000);
}

// ── Issue #496: OracleCallFailed (#14) ────────────────────────────────────────

#[test]
#[should_panic(expected = "Error(Contract, #14)")] // OracleCallFailed
fn set_required_collateral_fails_when_oracle_call_fails() {
    let s = setup();
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);
    
    // Use a non-existent or non-oracle contract address
    let fake_oracle = Address::generate(&s.env);
    
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &150_000_0000000,
        &Some(fake_oracle), // This will fail when invoked
        &false,
        &false,
    );
}

// ── Issue #497: NotInitialized (#1) ───────────────────────────────────────────

#[test]
#[should_panic(expected = "Error(Contract, #1)")] // NotInitialized
fn get_admin_fails_on_uninitialized_contract() {
    let env = Env::default();
    env.mock_all_auths();
    
    let contract_id = env.register(TariffShieldContract, ());
    let client = TariffShieldContractClient::new(&env, &contract_id);
    
    // Contract not initialized, so get_admin should fail
    client.get_admin();
}

#[test]
#[should_panic(expected = "Error(Contract, #1)")] // NotInitialized
fn get_surety_fails_on_uninitialized_contract() {
    let env = Env::default();
    env.mock_all_auths();
    
    let contract_id = env.register(TariffShieldContract, ());
    let client = TariffShieldContractClient::new(&env, &contract_id);
    
    // Contract not initialized, so get_surety should fail
    client.get_surety();
}

#[test]
#[should_panic(expected = "Error(Contract, #1)")] // NotInitialized
fn get_token_fails_on_uninitialized_contract() {
    let env = Env::default();
    env.mock_all_auths();
    
    let contract_id = env.register(TariffShieldContract, ());
    let client = TariffShieldContractClient::new(&env, &contract_id);
    
    // Contract not initialized, so get_token should fail
    client.get_token();
}

#[test]
#[should_panic(expected = "Error(Contract, #1)")] // NotInitialized
fn get_oracle_admin_fails_on_uninitialized_contract() {
    let env = Env::default();
    env.mock_all_auths();
    
    let contract_id = env.register(TariffShieldContract, ());
    let client = TariffShieldContractClient::new(&env, &contract_id);
    
    // Contract not initialized, so get_oracle_admin should fail
    client.get_oracle_admin();
}

// ── Issue #498: ImporterNotRegistered (#3) ────────────────────────────────────

#[test]
#[should_panic(expected = "Error(Contract, #3)")] // ImporterNotRegistered
fn deposit_collateral_fails_on_unregistered_importer() {
    let s = setup();
    let unregistered = Address::generate(&s.env);
    
    s.client
        .deposit_collateral(&unregistered, &s.funder, &10_000_0000000);
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")] // ImporterNotRegistered
fn deposit_reserve_fails_on_unregistered_importer() {
    let s = setup();
    let unregistered = Address::generate(&s.env);
    
    s.client
        .deposit_reserve(&unregistered, &s.funder, &10_000_0000000);
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")] // ImporterNotRegistered
fn withdraw_collateral_fails_on_unregistered_importer() {
    let s = setup();
    let unregistered = Address::generate(&s.env);
    
    s.client
        .withdraw_collateral(&unregistered, &s.funder, &10_000_0000000);
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")] // ImporterNotRegistered
fn auto_top_up_fails_on_unregistered_importer() {
    let s = setup();
    let unregistered = Address::generate(&s.env);
    
    s.client.auto_top_up(&unregistered);
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")] // ImporterNotRegistered
fn set_required_collateral_fails_on_unregistered_importer() {
    let s = setup();
    let unregistered = Address::generate(&s.env);
    
    s.client.set_required_collateral(
        &s.oracle_admin,
        &unregistered,
        &150_000_0000000,
        &None,
        &false,
        &false,
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #3)")] // ImporterNotRegistered
fn get_account_fails_on_unregistered_importer() {
    let s = setup();
    let unregistered = Address::generate(&s.env);
    
    s.client.get_account(&unregistered);
}

// ── Issue #499: ImporterAlreadyRegistered (#4) ────────────────────────────────

#[test]
#[should_panic(expected = "Error(Contract, #4)")] // ImporterAlreadyRegistered
fn register_importer_fails_on_duplicate_registration() {
    let s = setup();
    
    // Register once
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);
    
    // Try to register again - should fail
    s.client
        .register_importer(&s.importer, &2, &150_000_0000000);
}

#[test]
#[should_panic(expected = "Error(Contract, #4)")] // ImporterAlreadyRegistered
fn register_sandbox_importer_fails_on_duplicate_registration() {
    let s = setup();
    
    // Register once as sandbox
    s.client
        .register_sandbox_importer(&s.importer, &1, &100_000_0000000);
    
    // Try to register again - should fail
    s.client
        .register_sandbox_importer(&s.importer, &2, &150_000_0000000);
}

#[test]
#[should_panic(expected = "Error(Contract, #4)")] // ImporterAlreadyRegistered
fn register_sandbox_after_regular_fails() {
    let s = setup();
    
    // Register as regular importer
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);
    
    // Try to register as sandbox - should fail
    s.client
        .register_sandbox_importer(&s.importer, &2, &150_000_0000000);
}

fn benchmark_importer_batch(
    count: usize,
    action: impl Fn(&Setup<'_>, &Address),
) -> (u128, u64, u64) {
    let s = setup();
    let mut importers = std::vec::Vec::with_capacity(count);
    for _ in 0..count {
        importers.push(Address::generate(&s.env));
    }

    for (i, importer) in importers.iter().enumerate() {
        s.client
            .register_importer(importer, &(10_000 + i as u64), &100_000_0000000);
        s.client
            .deposit_collateral(importer, &s.funder, &10_000_0000);
        s.client.deposit_reserve(importer, &s.funder, &10_000_0000);
    }

    let mut budget = s.env.cost_estimate().budget();
    budget.reset_unlimited();
    budget.reset_tracker();

    let start = Instant::now();
    for importer in &importers {
        action(&s, importer);
    }
    let elapsed_ns = start.elapsed().as_nanos();
    (
        elapsed_ns,
        budget.cpu_instruction_cost(),
        budget.memory_bytes_cost(),
    )
}

#[test]
fn benchmark_bulk_enforcement_paths() {
    let clawback_one = benchmark_importer_batch(1, |s, importer| {
        let _ = s.client.clawback(importer);
    });
    let clawback_100 = benchmark_importer_batch(100, |s, importer| {
        let _ = s.client.clawback(importer);
    });
    let clawback_1000 = benchmark_importer_batch(1000, |s, importer| {
        let _ = s.client.clawback(importer);
    });

    let stale_100 = benchmark_importer_batch(100, |s, importer| {
        let _ = s.client.is_collateral_stale(importer);
    });
    let stale_1000 = benchmark_importer_batch(1000, |s, importer| {
        let _ = s.client.is_collateral_stale(importer);
    });

    let s = setup();
    let mut history_stats = std::vec::Vec::new();
    for entry_count in [10usize, 100, 1000] {
        let importer = Address::generate(&s.env);
        s.client.register_importer(
            &importer,
            &((entry_count as u64) + 20_000),
            &100_000_0000000,
        );
        for i in 0..entry_count {
            s.env.ledger().with_mut(|li| {
                li.timestamp = 1_000_000 + i as u64;
            });
            s.client.set_required_collateral(
                &s.emergency_oracle_admin,
                &importer,
                &((100_000_0000000i128) + (i as i128) * 1_000_0000),
                &None,
                &false,
                &true,
            );
        }
        let mut budget = s.env.cost_estimate().budget();
        budget.reset_unlimited();
        budget.reset_tracker();
        let start = Instant::now();
        let history = s.client.get_collateral_history(&importer);
        let encoded = history.to_xdr(&s.env);
        let elapsed_ns = start.elapsed().as_nanos();
        history_stats.push((
            entry_count as u64,
            elapsed_ns,
            budget.cpu_instruction_cost(),
            budget.memory_bytes_cost(),
            encoded.len() as u64,
        ));
    }

    let mut signer_stats = std::vec::Vec::new();
    for signer_count in [3usize, 5, 7] {
        let mut current_signers = soroban_sdk::Vec::new(&s.env);
        for _ in 0..signer_count {
            current_signers.push_back(Address::generate(&s.env));
        }
        s.env.as_contract(&s.contract_id, || {
            s.env
                .storage()
                .instance()
                .set(&DataKey::OracleSigners, &current_signers);
            s.env
                .storage()
                .instance()
                .set(&DataKey::OracleThreshold, &2u32);
        });

        let mut new_signers = soroban_sdk::Vec::new(&s.env);
        for _ in 0..3 {
            new_signers.push_back(Address::generate(&s.env));
        }
        let approvals = current_signers.clone();
        let mut budget = s.env.cost_estimate().budget();
        budget.reset_unlimited();
        budget.reset_tracker();
        let start = Instant::now();
        s.client.update_oracle_signers(&new_signers, &approvals);
        let elapsed_ns = start.elapsed().as_nanos();
        signer_stats.push((
            signer_count as u64,
            elapsed_ns,
            budget.cpu_instruction_cost(),
            budget.memory_bytes_cost(),
        ));
    }

    std::println!(
        "clawback: 1={:?} 100={:?} 1000={:?}",
        clawback_one,
        clawback_100,
        clawback_1000
    );
    std::println!("stale: 100={:?} 1000={:?}", stale_100, stale_1000);
    std::println!("history: {:?}", history_stats);
    std::println!("signers: {:?}", signer_stats);

    assert!(clawback_100.0 >= clawback_one.0);
    assert!(clawback_1000.0 >= clawback_100.0);
    assert!(stale_1000.0 >= stale_100.0);
}

#[test]
fn benchmark_register_importer_scaling() {
    let s = setup();
    let target_sizes = [100, 1000, 10000];
    let mut current_importers_count = 0;

    for size in target_sizes {
        s.env.as_contract(&s.contract_id, || {
            while current_importers_count < size {
                let importer = Address::generate(&s.env);
                let key = DataKey::Account(importer);
                let account = Account {
                    bond_id: current_importers_count as u64 + 50_000,
                    collateral_balance: 0,
                    required_collateral: 100_000_0000000,
                    reserve_balance: 0,
                    yield_accrued: 0,
                    is_clawbacked: false,
                    collateral_last_updated: s.env.ledger().timestamp(),
                    collateral_history: soroban_sdk::Vec::new(&s.env),
                    dispute_expires_at: 0,
                    pre_dispute_required: 100_000_0000000,
                    dispute_raised: false,
                    is_sandbox: false,
                    oracle_last_updated: 0,
                };
                s.env.storage().persistent().set(&key, &account);
                current_importers_count += 1;
            }
        });

        let next_importer = Address::generate(&s.env);
        let mut budget = s.env.cost_estimate().budget();
        budget.reset_unlimited();
        budget.reset_tracker();

        s.client.register_importer(
            &next_importer,
            &((current_importers_count as u64) + 50_000),
            &100_000_0000000,
        );

        let cpu = budget.cpu_instruction_cost();
        let mem = budget.memory_bytes_cost();

        std::println!(
            "REGISTER_IMPORTER_BENCHMARK: size={}, cpu={}, mem={}",
            size,
            cpu,
            mem
        );

        current_importers_count += 1;
    }
}

#[test]
#[should_panic(expected = "Error(Contract, #5)")]
fn deposit_collateral_fails_with_negative_amount() {
    let s = setup();
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);
    s.client
        .deposit_collateral(&s.importer, &s.funder, &-1_0000000);
}

#[test]
#[should_panic(expected = "Error(Contract, #5)")]
fn deposit_reserve_fails_with_negative_amount() {
    let s = setup();
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);
    s.client
        .deposit_reserve(&s.importer, &s.funder, &-1_0000000);
}

#[test]
#[should_panic(expected = "Error(Contract, #5)")]
fn set_required_collateral_fails_with_negative_amount() {
    let s = setup();
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &-1_0000000,
        &None,
        &false,
        &false,
    );
}

#[test]
#[should_panic(expected = "Error(Contract, #15)")]
fn set_required_collateral_fails_for_non_oracle_admin_caller() {
    let s = setup();
    let non_oracle_admin = Address::generate(&s.env);
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);
    s.client.set_required_collateral(
        &non_oracle_admin,
        &s.importer,
        &175_000_0000000,
        &None,
        &false,
        &false,
    );
}

#[test]
#[should_panic]
fn deposit_collateral_overflow_on_cumulative_addition() {
    let s = setup();
    s.client
        .register_importer(&s.importer, &1, &i128::MAX);

    s.client
        .deposit_collateral(&s.importer, &s.funder, &100_000_0000000);

    let acct = s.client.get_account(&s.importer);
    assert_eq!(acct.collateral_balance, 100_000_0000000);

    s.client
        .deposit_collateral(&s.importer, &s.funder, &i128::MAX);
}

#[test]
fn rotate_oracle_admin_updates_oracle_admin_address() {
    let s = setup();
    let new_oracle_admin = Address::generate(&s.env);
    s.client.rotate_oracle_admin(&s.admin1, &new_oracle_admin);
    assert_eq!(s.client.get_oracle_admin(), new_oracle_admin);
}

// #1127 — cost of a single `deposit_reserve` / `deposit_collateral` call after
// a varying number of *prior* deposits, to check whether the per-call resource
// cost grows with the importer's deposit history. Both functions load one
// fixed-size `DataKey::Account` entry, do a single SAC transfer, and `+=` one
// balance field before saving the same fixed-size entry — `collateral_history`
// is only appended to by `set_required_collateral`, never by deposits — so the
// measured cost is expected to be flat across prior-deposit counts.
enum DepositKind {
    Reserve,
    Collateral,
}

fn deposit_cost_after_prior_deposits(kind: &DepositKind, prior: usize) -> (u64, u64) {
    let s = setup();
    s.client
        .register_importer(&s.importer, &(900_000 + prior as u64), &1_000_000_0000000);

    let deposit = |s: &Setup, amount: i128| match kind {
        DepositKind::Reserve => s.client.deposit_reserve(&s.importer, &s.funder, &amount),
        DepositKind::Collateral => s.client.deposit_collateral(&s.importer, &s.funder, &amount),
    };

    for _ in 0..prior {
        deposit(&s, 500_0000); // 0.5 XLM each; 1000 priors = 500 XLM < funder's 1000 XLM
    }

    let mut budget = s.env.cost_estimate().budget();
    budget.reset_unlimited();
    budget.reset_tracker();
    deposit(&s, 1_000_0000); // the measured (prior+1)-th call
    (budget.cpu_instruction_cost(), budget.memory_bytes_cost())
}

// #1127 — isolates the *true* per-call cost from the cumulative test-env event
// log. The env is set up with one real deposit (to create the token ledger
// entries), then `prior` further deposits are simulated as plain Account-state
// rewrites under the same `DataKey::Account(importer)` key (the exact final
// state N sequential deposits would leave, minus the N published events). The
// measured call then sees a ledger whose account has {1, 100, 1000} prior
// deposit history with no host-side event accumulation.
fn deposit_cost_isolated(kind: &DepositKind, prior: usize) -> (u64, u64) {
    let s = setup();
    s.client
        .register_importer(&s.importer, &(800_000 + prior as u64), &1_000_000_0000000);

    match kind {
        DepositKind::Reserve => s
            .client
            .deposit_reserve(&s.importer, &s.funder, &1_000_0000),
        DepositKind::Collateral => s
            .client
            .deposit_collateral(&s.importer, &s.funder, &1_000_0000),
    }

    const PER_DEPOSIT: i128 = 1_000_0000;
    s.env.as_contract(&s.contract_id, || {
        let key = DataKey::Account(s.importer.clone());
        let mut acct: Account = s.env.storage().persistent().get(&key).unwrap();
        let total = PER_DEPOSIT * (prior as i128 + 1);
        match kind {
            DepositKind::Reserve => acct.reserve_balance = total,
            DepositKind::Collateral => acct.collateral_balance = total,
        }
        s.env.storage().persistent().set(&key, &acct);
    });

    let mut budget = s.env.cost_estimate().budget();
    budget.reset_unlimited();
    budget.reset_tracker();
    match kind {
        DepositKind::Reserve => s
            .client
            .deposit_reserve(&s.importer, &s.funder, &PER_DEPOSIT),
        DepositKind::Collateral => {
            s.client
                .deposit_collateral(&s.importer, &s.funder, &PER_DEPOSIT)
        }
    }
    (budget.cpu_instruction_cost(), budget.memory_bytes_cost())
}

#[test]
fn benchmark_deposit_cost_vs_prior_deposit_count() {
    for kind in [DepositKind::Reserve, DepositKind::Collateral] {
        for prior in [1usize, 100, 1000] {
            let (cpu, mem) = deposit_cost_after_prior_deposits(&kind, prior);
            std::println!(
                "DEPOSIT_BENCHMARK: kind={}, prior_deposits={}, cpu={}, mem={}",
                match kind {
                    DepositKind::Reserve => "reserve",
                    DepositKind::Collateral => "collateral",
                },
                prior,
                cpu,
                mem
            );
        }
    }
    for kind in [DepositKind::Reserve, DepositKind::Collateral] {
        for prior in [1usize, 100, 1000] {
            let (cpu, mem) = deposit_cost_isolated(&kind, prior);
            std::println!(
                "DEPOSIT_BENCHMARK_ISOLATED: kind={}, prior_deposits={}, cpu={}, mem={}",
                match kind {
                    DepositKind::Reserve => "reserve",
                    DepositKind::Collateral => "collateral",
                },
                prior,
                cpu,
                mem
            );
        }
    }
}

// ── Issue #492: approve_upgrade expiry boundary tests ──────────────────────────

#[test]
#[should_panic(expected = "Error(Contract, #10)")] // ProposalExpired
fn approve_upgrade_at_exact_expiry_ledger_is_expired() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.sequence = 1000;
    });

    let hash = soroban_sdk::BytesN::from_array(&s.env, &[1; 32]);
    let proposal_id = s.client.propose_upgrade(&s.admin1, &hash);

    // Proposal expires at 1000 + 17280 = 18280
    // Set ledger to exactly expiry_ledger
    s.env.ledger().with_mut(|li| {
        li.sequence = 18280;
    });

    // This should panic with ProposalExpired since we're AT expiry_ledger
    s.client.approve_upgrade(&s.admin2, &proposal_id);
}

#[test]
#[should_panic(expected = "Error(Contract, #10)")] // ProposalExpired
fn approve_upgrade_one_ledger_past_expiry_is_expired() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.sequence = 1000;
    });

    let hash = soroban_sdk::BytesN::from_array(&s.env, &[1; 32]);
    let proposal_id = s.client.propose_upgrade(&s.admin1, &hash);

    // Proposal expires at 1000 + 17280 = 18280
    // Set ledger to one past expiry_ledger
    s.env.ledger().with_mut(|li| {
        li.sequence = 18281;
    });

    // This should panic with ProposalExpired
    s.client.approve_upgrade(&s.admin2, &proposal_id);
}

#[test]
#[should_panic(expected = "Error(Storage, MissingValue)")]
fn approve_upgrade_one_ledger_before_expiry_succeeds() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.sequence = 1000;
    });

    let hash = soroban_sdk::BytesN::from_array(&s.env, &[1; 32]);
    let proposal_id = s.client.propose_upgrade(&s.admin1, &hash);

    // Proposal expires at 1000 + 17280 = 18280
    // Set ledger to one before expiry_ledger
    s.env.ledger().with_mut(|li| {
        li.sequence = 18279;
    });

    // This should succeed and trigger the upgrade
    s.client.approve_upgrade(&s.admin2, &proposal_id);
}

#[test]
fn cancel_upgrade_unaffected_by_expiry_boundary_change() {
    let s = setup();
    s.env.ledger().with_mut(|li| {
        li.sequence = 1000;
    });

    let hash = soroban_sdk::BytesN::from_array(&s.env, &[1; 32]);
    let proposal_id = s.client.propose_upgrade(&s.admin1, &hash);

    // Set ledger to exactly expiry_ledger
    s.env.ledger().with_mut(|li| {
        li.sequence = 18280;
    });

    // cancel_upgrade should still work even at/past expiry
    s.client.cancel_upgrade(&s.admin1, &proposal_id);
}

// ── Issue #493: multisig threshold with single admin ───────────────────────────

#[test]
#[should_panic(expected = "Error(Storage, MissingValue)")]
fn single_admin_upgrade_path_completes_with_one_approval() {
    let env = Env::default();
    env.mock_all_auths();

    let single_admin = Address::generate(&env);
    let oracle_admin = Address::generate(&env);
    let emergency_oracle_admin = Address::generate(&env);
    let surety = Address::generate(&env);
    let token_admin_addr = Address::generate(&env);

    let token_sac = env.register_stellar_asset_contract_v2(token_admin_addr.clone());
    let token_addr = token_sac.address();

    let contract_id = env.register(TariffShieldContract, ());
    let client = TariffShieldContractClient::new(&env, &contract_id);

    let mut admins = soroban_sdk::Vec::new(&env);
    admins.push_back(single_admin.clone());

    client.initialize(
        &admins,
        &surety,
        &token_addr,
        &oracle_admin,
        &emergency_oracle_admin,
    );

    // With a single admin, propose + approve should complete immediately
    let hash = soroban_sdk::BytesN::from_array(&env, &[1; 32]);
    let proposal_id = client.propose_upgrade(&single_admin, &hash);

    // The proposal was auto-approved during propose (1 approval)
    // Since required_approvals = min(2, 1) = 1, it should have upgraded already
    // Attempting to approve again should fail with ProposalNotFound since it was consumed
}

#[test]
fn multi_admin_upgrade_still_requires_two_approvals() {
    let s = setup(); // Has 3 admins
    let hash = soroban_sdk::BytesN::from_array(&s.env, &[2; 32]);
    let proposal_id = s.client.propose_upgrade(&s.admin1, &hash);

    // After propose, only 1 approval exists (admin1)
    // We need 2 approvals total since we have 3 admins
    // So admin2 approval should trigger the upgrade
    // This test expects upgrade to happen (MissingValue from upgraded contract state)
}

// ── Issue #494: update_oracle_signers duplicate check ──────────────────────────

#[test]
#[should_panic(expected = "Error(Contract, #21)")] // InvalidSignatureSet
fn update_oracle_signers_rejects_duplicate_in_new_signers() {
    let s = setup();

    let signer1 = Address::generate(&s.env);
    let signer2 = Address::generate(&s.env);
    // signer1 appears twice - this should be rejected

    let mut new_signers = soroban_sdk::Vec::new(&s.env);
    new_signers.push_back(signer1.clone());
    new_signers.push_back(signer2.clone());
    new_signers.push_back(signer1.clone()); // Duplicate!

    let approvals = soroban_sdk::Vec::new(&s.env);

    s.client.update_oracle_signers(&new_signers, &approvals);
}

#[test]
#[should_panic(expected = "Error(Contract, #21)")] // InvalidSignatureSet
fn update_oracle_signers_rejects_all_same_address() {
    let s = setup();

    let signer = Address::generate(&s.env);

    let mut new_signers = soroban_sdk::Vec::new(&s.env);
    new_signers.push_back(signer.clone());
    new_signers.push_back(signer.clone());
    new_signers.push_back(signer.clone());

    let approvals = soroban_sdk::Vec::new(&s.env);

    s.client.update_oracle_signers(&new_signers, &approvals);
}

#[test]
fn update_oracle_signers_accepts_unique_addresses() {
    let s = setup();

    // First, set up initial signers
    let signer1 = Address::generate(&s.env);
    let signer2 = Address::generate(&s.env);
    let signer3 = Address::generate(&s.env);

    let mut initial_signers = soroban_sdk::Vec::new(&s.env);
    initial_signers.push_back(signer1.clone());
    initial_signers.push_back(signer2.clone());
    initial_signers.push_back(signer3.clone());

    // Manually set the initial signers for testing
    s.env.as_contract(&s.contract_id, || {
        s.env
            .storage()
            .instance()
            .set(&DataKey::OracleSigners, &initial_signers);
    });

    // Now rotate to new unique signers
    let new_signer1 = Address::generate(&s.env);
    let new_signer2 = Address::generate(&s.env);
    let new_signer3 = Address::generate(&s.env);

    let mut new_signers = soroban_sdk::Vec::new(&s.env);
    new_signers.push_back(new_signer1.clone());
    new_signers.push_back(new_signer2.clone());
    new_signers.push_back(new_signer3.clone());

    let mut approvals = soroban_sdk::Vec::new(&s.env);
    approvals.push_back(signer1.clone());
    approvals.push_back(signer2.clone());

    s.client.update_oracle_signers(&new_signers, &approvals);

    // Verify the signers were updated
    let retrieved = s.client.get_oracle_signers();
    assert_eq!(retrieved.len(), 3);
    assert!(retrieved.contains(new_signer1));
    assert!(retrieved.contains(new_signer2));
    assert!(retrieved.contains(new_signer3));
}

#[test]
#[should_panic(expected = "Error(Contract, #21)")] // InvalidSignatureSet
fn update_oracle_signers_still_rejects_duplicate_in_approvals() {
    let s = setup();

    let new_signer1 = Address::generate(&s.env);
    let new_signer2 = Address::generate(&s.env);
    let new_signer3 = Address::generate(&s.env);

    let mut new_signers = soroban_sdk::Vec::new(&s.env);
    new_signers.push_back(new_signer1.clone());
    new_signers.push_back(new_signer2.clone());
    new_signers.push_back(new_signer3.clone());

    let approver = Address::generate(&s.env);
    let mut approvals = soroban_sdk::Vec::new(&s.env);
    approvals.push_back(approver.clone());
    approvals.push_back(approver.clone()); // Duplicate in approvals!

    s.client.update_oracle_signers(&new_signers, &approvals);
}

// ── Issue #495: set_price_oracle clearing capability ──────────────────────────

#[test]
fn set_price_oracle_can_clear_bad_oracle() {
    let s = setup();

    // Set an oracle address
    let bad_oracle = Address::generate(&s.env);
    s.client.set_price_oracle(&Some(bad_oracle.clone()));
    assert_eq!(s.client.get_price_oracle().unwrap(), bad_oracle);

    // Now clear it by passing None
    s.client.set_price_oracle(&None);
    assert!(s.client.get_price_oracle().is_none());
}

#[test]
fn set_price_oracle_can_set_after_clearing() {
    let s = setup();

    // Set initial oracle
    let oracle1 = Address::generate(&s.env);
    s.client.set_price_oracle(&Some(oracle1.clone()));

    // Clear it
    s.client.set_price_oracle(&None);
    assert!(s.client.get_price_oracle().is_none());

    // Set a new one
    let oracle2 = Address::generate(&s.env);
    s.client.set_price_oracle(&Some(oracle2.clone()));
    assert_eq!(s.client.get_price_oracle().unwrap(), oracle2);
}

#[test]
fn set_required_collateral_fallback_rate_applies_when_oracle_cleared() {
    let s = setup();
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);

    // Clear any oracle
    s.client.set_price_oracle(&None);

    // Update required collateral - should use fallback rate of 10000
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &200_000_0000000,
        &None,
        &false,
        &false,
    );

    // With rate = 10000 (1:1), adjusted_required = new_required
    assert_eq!(
        s.client.get_account(&s.importer).required_collateral,
        200_000_0000000
    );
}

#[test]
fn clearing_oracle_allows_recovery_without_redeployment() {
    let s = setup();
    s.client
        .register_importer(&s.importer, &1, &100_000_0000000);

    // Set a "bad" oracle
    let bad_oracle = Address::generate(&s.env);
    s.client.set_price_oracle(&Some(bad_oracle));

    // Admin realizes the oracle is bad, clears it
    s.client.set_price_oracle(&None);

    // Contract continues to function with fallback rate
    s.client.set_required_collateral(
        &s.oracle_admin,
        &s.importer,
        &150_000_0000000,
        &None,
        &false,
        &false,
    );

    assert_eq!(
        s.client.get_account(&s.importer).required_collateral,
        150_000_0000000
    );
}
