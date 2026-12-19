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

### Read Methods

#### `getAccount(importerAddress: string)`

Returns the on-chain state for a specific importer.

- **Parameters**: `importerAddress` (Stellar public key)
- **Returns**: `Promise<TariffShieldAccount>`

### Write Methods

Write methods require a signing `Keypair` and return the transaction hash along with any decoded result.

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

_(See source for full list of methods including `initialize`, `registerImporter`, `depositCollateral`, `depositReserve`, `setRequiredCollateral`, `withdrawCollateral`, `accrueYield`)_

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
import { Keypair } from "stellar-sdk";

// 1. Initialize client
const client = new TariffShieldClient({ ... });

// 2. Setup keys
const admin = Keypair.fromSecret("S_ADMIN_SECRET...");
const importer = Keypair.fromSecret("S_IMPORTER_SECRET...");

// 3. Register importer
await client.registerImporter(admin, importer.publicKey(), 1001, "500000000");

// 4. Deposit reserve
await client.depositReserve(importer, importer.publicKey(), "1000000000");

// 5. Trigger auto top-up
const result = await client.autoTopUp(admin, importer.publicKey());
console.log(`Moved ${result.result} stroops to collateral in tx ${result.txHash}`);
```

## Smoke Test

You can verify the SDK is configured correctly by running the read-only smoke test script:

```bash
npm run sdk-smoke   # from the repo root; same as: npx tsx scripts/sdk-smoke.ts
```
