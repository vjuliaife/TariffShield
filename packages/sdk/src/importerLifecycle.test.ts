import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  Account,
  Keypair,
  Networks,
  StrKey,
  Transaction,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { TariffShieldClient } from './index.js';

const CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 9));

type AccountState = {
  bond_id: bigint;
  collateral_balance: bigint;
  required_collateral: bigint;
  reserve_balance: bigint;
  yield_accrued: bigint;
  is_clawbacked: boolean;
  collateral_last_updated: bigint;
  dispute_raised: boolean;
};

/**
 * A stateful stand-in for the contract's importer ledger. It applies the same arithmetic the contract does
 * (auto_top_up moves min(required - collateral, reserve) from reserve to collateral) and serves get_account from that state.
 */
function fakeContract() {
  const accounts = new Map<string, AccountState>();
  const sentHashes: string[] = [];
  const confirmed = new Map<string, { returnValue?: xdr.ScVal; ledger: number; applicationOrder: number }>();
  let ledger = 1000;

  const decode = (tx: Transaction) => {
    const func = (tx.operations[0] as unknown as { func: xdr.HostFunction }).func.invokeContract();
    return {
      fn: func.functionName().toString(),
      args: func.args().map((a) => scValToNative(a)),
    };
  };

  const server = {
    getAccount: async (id: string) => new Account(id, '1'),
    prepareTransaction: async (tx: Transaction) => tx,
    sendTransaction: async (tx: Transaction) => {
      const { fn, args } = decode(tx);
      const importer = args[0] as string;
      let returnValue: xdr.ScVal | undefined;
      switch (fn) {
        case 'register_importer': {
          const [, bondId, required] = args as [string, bigint, bigint];
          accounts.set(importer, {
            bond_id: BigInt(bondId),
            collateral_balance: 0n,
            required_collateral: BigInt(required),
            reserve_balance: 0n,
            yield_accrued: 0n,
            is_clawbacked: false,
            collateral_last_updated: 0n,
            dispute_raised: false,
          });
          break;
        }
        case 'deposit_collateral': {
          const acct = accounts.get(importer)!;
          acct.collateral_balance += args[2] as bigint;
          break;
        }
        case 'deposit_reserve': {
          const acct = accounts.get(importer)!;
          acct.reserve_balance += args[2] as bigint;
          break;
        }
        case 'auto_top_up': {
          const acct = accounts.get(importer)!;
          const shortfall = acct.required_collateral - acct.collateral_balance;
          const moved = shortfall > 0n && acct.reserve_balance > 0n
            ? (shortfall < acct.reserve_balance ? shortfall : acct.reserve_balance)
            : 0n;
          acct.collateral_balance += moved;
          acct.reserve_balance -= moved;
          returnValue = nativeToScVal(moved, { type: 'i128' });
          break;
        }
        default:
          throw new Error(`fake contract: unexpected write ${fn}`);
      }
      const hash = tx.hash().toString('hex');
      sentHashes.push(hash);
      ledger += 1;
      confirmed.set(hash, { returnValue, ledger, applicationOrder: sentHashes.length });
      return { status: 'PENDING', hash };
    },
    getTransaction: async (hash: string) => {
      const entry = confirmed.get(hash);
      if (!entry) return { status: 'NOT_FOUND' };
      return { status: 'SUCCESS', ...entry };
    },
    simulateTransaction: async (tx: Transaction) => {
      const { fn, args } = decode(tx);
      if (fn !== 'get_account') throw new Error(`fake contract: unexpected read ${fn}`);
      const acct = accounts.get(args[0] as string);
      if (!acct) return { error: 'account not registered' };
      return { result: { retval: nativeToScVal(acct) } };
    },
  };

  return { server: server as unknown as rpc.Server, sentHashes };
}

describe('importer lifecycle against a mocked Soroban RPC', () => {
  it('registers, deposits, and auto-tops-up, with state read back consistently after each step', async () => {
    const { server, sentHashes } = fakeContract();
    const client = new TariffShieldClient({
      contractId: CONTRACT_ID,
      networkPassphrase: Networks.TESTNET,
      server,
      skipCompatibilityCheck: true,
    });
    const importer = Keypair.random();
    const funder = Keypair.random().publicKey();
    const importerAddress = importer.publicKey();

    const registered = await client.registerImporter(importer, importerAddress, 7n, 1000n);
    const collateral = await client.depositCollateral(importer, importerAddress, funder, 600n);
    const reserve = await client.depositReserve(importer, importerAddress, funder, 500n);

    const afterDeposits = await client.getAccount(importerAddress);
    assert.equal(afterDeposits.bondId, 7n);
    assert.equal(afterDeposits.collateralBalance, 600n);
    assert.equal(afterDeposits.reserveBalance, 500n);
    assert.equal(afterDeposits.requiredCollateral, 1000n);

    const topUp = await client.autoTopUp(importer, importerAddress);
    assert.equal(topUp.result, 400n);

    const afterTopUp = await client.getAccount(importerAddress);
    assert.equal(afterTopUp.collateralBalance, 1000n);
    assert.equal(afterTopUp.reserveBalance, 100n);

    const results = [registered, collateral, reserve, topUp];
    const hashes = results.map((r) => r.txHash);
    assert.equal(new Set(hashes).size, 4, 'each call must produce its own transaction');
    assert.deepEqual(hashes, sentHashes, 'each InvokeResult must trace to the hash the RPC accepted');
    for (let i = 1; i < results.length; i++) {
      assert.ok(results[i]!.ledgerSequence > results[i - 1]!.ledgerSequence);
    }
  });
});
