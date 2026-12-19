# TariffShield SDK

The official TypeScript SDK for interacting with the TariffShield Soroban smart contract.

## Installation

```bash
npm install @tariffshield/sdk
```

### Peer Dependencies

The SDK requires `stellar-sdk` as a peer dependency:

```bash
npm install stellar-sdk
```

## Configuration

Initialize the client with your network details:

```typescript
import { TariffShieldClient } from '@tariffshield/sdk';

const client = new TariffShieldClient({
  rpcUrl: 'https://soroban-testnet.stellar.org',
  contractId: 'CBLASRVG7NRAFP2CDPVSF4WTJBKC6L4FKT2XHR3OH7CLICUBPVQ4PBBF',
  networkPassphrase: 'Test SDF Network ; September 2015',
});
```

## API Reference

All **write methods** require a signing `Keypair`, build and submit a Soroban transaction, and resolve to an `InvokeResult<T>`:

```typescript
export interface InvokeResult<T> {
  txHash: string;           // hash of the submitted transaction
  result: T;                // decoded contract return value (null when the contract returns nothing)
  ledgerSequence: number;   // ledger that included the transaction
  applicationOrder: number; // position of the transaction within that ledger
}
```

All **read methods** are simulation-only — they are never signed or submitted.

### Read Methods

#### `getAccount(importerAddress: string)`

Returns the on-chain state for a specific importer.

- **Parameters**: `importerAddress` (Stellar public key)
- **Returns**: `Promise<TariffShieldAccount>`

### Write Methods

#### `initialize(signer: Keypair, admin: string, surety: string, token: string)`

One-time contract initialization that records the admin, surety, and settlement token addresses.

- **Returns**: `Promise<InvokeResult<null>>`

#### `registerImporter(signer: Keypair, importerAddress: string, bondId: bigint, requiredCollateral: bigint)`

Creates a zero-balance importer account on-chain and sets the initial collateral requirement.

- **Returns**: `Promise<InvokeResult<null>>`

#### `depositCollateral(signer: Keypair, importerAddress: string, fromAddress: string, amount: bigint)`

Transfers `amount` stroops from `fromAddress` into the importer's collateral bucket.

- **Returns**: `Promise<InvokeResult<null>>`

#### `depositReserve(signer: Keypair, importerAddress: string, fromAddress: string, amount: bigint)`

Transfers `amount` stroops from `fromAddress` into the importer's yield-bearing reserve bucket.

- **Returns**: `Promise<InvokeResult<null>>`

#### `setRequiredCollateral(signers: Keypair[], importerAddress: string, newRequired: bigint, priceOracleContract?: string, bypassRateLimit?: boolean, emergency?: boolean)`

Oracle/admin action that updates the required collateral. Accepts one or more signers (multi-signature); when `priceOracleContract` is supplied the new value is sourced from that oracle. Opens a 72-hour dispute window on the account.

- **Returns**: `Promise<InvokeResult<null>>`

#### `autoTopUp(signer: Keypair, importerAddress: string)`

Permissionlessly moves funds from the reserve to the collateral balance if the importer is under-collateralized.

- **Parameters**:
  - `signer`: Any valid Stellar Keypair
  - `importerAddress`: Target importer public key
- **Returns**: `Promise<InvokeResult<bigint>>` — `result` is the amount moved, in stroops

#### `clawback(suretySigner: Keypair, importerAddress: string)`

Surety admin action to seize collateral and reserve funds, freezing the account.

- **Parameters**:
  - `suretySigner`: The authorized surety Keypair
  - `importerAddress`: Target importer public key
- **Returns**: `Promise<InvokeResult<bigint>>` — `result` is the amount clawed back, in stroops

#### `transferAdmin(signer: Keypair, newAdminAddress: string)`

Hands the platform admin role to `newAdminAddress`. The current admin signs the handoff; the new admin is effective immediately and an `admin_transferred` event is emitted.

- **Parameters**:
  - `signer`: The current platform admin Keypair
  - `newAdminAddress`: The incoming admin public key
- **Returns**: `Promise<InvokeResult<null>>`

#### `raiseDispute(signer: Keypair, importerAddress: string)`

The importer formally disputes the most recent oracle-set required collateral. Must be called within the 72-hour window opened by `setRequiredCollateral` (#336).

- **Parameters**:
  - `signer`: The importer's Keypair
  - `importerAddress`: The importer being disputed
- **Returns**: `Promise<InvokeResult<null>>`

#### `resolveDispute(signer: Keypair, importerAddress: string, accept: boolean)`

Platform admin resolves an open dispute. `accept: true` keeps the new oracle value; `accept: false` reverts the requirement to the pre-dispute value (#336).

- **Parameters**:
  - `signer`: The platform admin Keypair
  - `importerAddress`: The importer with the open dispute
  - `accept`: Whether to keep (`true`) or revert (`false`) the disputed value
- **Returns**: `Promise<InvokeResult<null>>`

#### `updateOracleSigners(signer: Keypair, newSigners: string[], approvals: string[])`

Admin-only, multi-signature update of the oracle signer set. Each new signer must be approved by an existing signer in `approvals`.

- **Returns**: `Promise<InvokeResult<void>>`

## Types

```typescript
export interface TariffShieldAccount {
  bondId: bigint;
  collateralBalance: bigint;
  requiredCollateral: bigint;
  reserveBalance: bigint;
  yieldAccrued: bigint;
  isClawbacked: boolean;
  collateralLastUpdated: bigint;
  disputeExpiresAt: bigint;
  preDisputeRequired: bigint;
  disputeRaised: boolean;
  oracleLastUpdated: bigint;
}

export interface CollateralHistoryEntry {
  value: bigint;
  timestamp: bigint;
}

export interface InvokeResult<T> {
  txHash: string;
  result: T;
  ledgerSequence: number;
  applicationOrder: number;
}
```

## Error Handling

Every error the SDK throws extends `SdkError`. When a simulation failure reports a contract error code, the SDK throws a `ContractError` (or subclass) carrying `code: ContractErrorCode`. Codes match `contracts/tariff-shield/src/errors.rs`, for example `ContractErrorCode.AccountFrozen = 7`, which is thrown as `AccountFrozenError`.

```typescript
import { AccountFrozenError, SdkError } from '@tariffshield/sdk';

try {
  await client.clawback(surety, importer);
} catch (err) {
  if (err instanceof AccountFrozenError) {
    // importer is already frozen
  } else if (err instanceof SdkError) {
    // other SDK or RPC failure; err.cause holds the underlying error
  }
}
```

Limitation: contract codes are read from simulation output. A transaction that fails after submission is reported as a plain `SdkError`.

## End-to-End Importer Workflow Example

```typescript
import { Keypair } from "@stellar/stellar-sdk";

// 1. Initialize client
const client = new TariffShieldClient({ ... });

// 2. Setup keys
const admin = Keypair.fromSecret("S_ADMIN_SECRET...");
const importer = Keypair.fromSecret("S_IMPORTER_SECRET...");

// 3. Register importer
// bondId and requiredCollateral must be bigint (on-chain u64/i128 values)
await client.registerImporter(admin, importer.publicKey(), 1001n, 500_0000000n);

// 4. Deposit reserve (signer, importer, from, amount)
await client.depositReserve(importer, importer.publicKey(), importer.publicKey(), 1000_0000000n);

// 5. Trigger auto top-up
const result = await client.autoTopUp(admin, importer.publicKey());
console.log(`Moved ${result.result} stroops to collateral in tx ${result.txHash}`);
```

> **Note:** On-chain numeric values — `bondId`, `requiredCollateral`, deposit/withdraw amounts, etc. — must be passed as `bigint`, not `number` or `string`, since the contract parameters are `u64`/`i128` and can exceed JavaScript's safe integer range. Use bigint literals (`1001n`) or `BigInt(...)`. Amounts are in stroops (7 decimal places).

## Smoke Test

You can verify the SDK is configured correctly by running the read-only smoke test script:

```bash
npm run sdk-smoke   # from the repo root; same as: npx tsx scripts/sdk-smoke.ts
```
