# TariffShield SDK Usage Tutorial: The Importer Lifecycle

This tutorial provides a narrative walk-through of the TariffShield SDK. You will learn how to use the SDK to complete a real business flow: from registering an importer to depositing collateral and reserves, simulating a tariff spike, triggering an auto-top-up, and accruing yield. It then covers the administrative and audit surface — reading contract configuration, transferring the admin role, raising and resolving a collateral dispute, and replaying the on-chain collateral history.

---

## Prerequisites

Before starting, ensure you have the following configured and running:
1. **Node.js**: Version 20 or higher.
2. **Stellar Testnet Account**: A funded Stellar Testnet account to pay for transaction fees (the tutorial will show how to fund newly generated keys via Friendbot).
3. **Soroban Contract ID**: The contract must be deployed on Stellar Testnet, and its Contract ID (e.g., `CBLASRVG7NRAFP2CDPVSF4WTJBKC6L4FKT2XHR3OH7CLICUBPVQ4PBBF`) must be known.
4. **TariffShield API**: The backend Express orchestrator must be running locally (`http://localhost:3002`) or deployed on Render.
5. **Built SDK (when working inside this repo)**: `packages/sdk/package.json` sets `"main": "./dist/index.js"`, and `npm install` does not build it. On a fresh clone, run this before using the SDK by its package name (`@tariffshield/sdk`):

   ```bash
   npm run build --workspace=packages/sdk
   ```

   Without it, scripts such as `scripts/check-contract-version.ts` fail with a module-not-found error for `@tariffshield/sdk`. Rebuild after changing anything in `packages/sdk/src`.

   > **Which import pattern should new scripts use?** The in-repo scripts are inconsistent: `scripts/check-contract-version.ts` imports the built package (`@tariffshield/sdk`, needs the build above), while `scripts/migrate-storage.ts`, `scripts/backup-state.ts` and `scripts/sdk-smoke.ts` import the source directly (`../packages/sdk/src/index.js`) and work without a build. For new scripts, prefer the source import so they run on a fresh clone; use the package name only if you are testing the published/built artifact.

---

## Step 1: Installation & Client Instantiation

First, install the TariffShield SDK and the underlying Stellar SDK:

```bash
npm install @tariff-shield/sdk @stellar/stellar-sdk
```

To check that the SDK can reach the deployed testnet contract from `deployments.json`, run the read-only smoke test from the repo root: `npm run sdk-smoke`.

Now, instantiate the `TariffShieldClient`. The client manages RPC connections, transaction building, simulation, and submission.

```typescript
import { Keypair } from "@stellar/stellar-sdk";
import { TariffShieldClient } from "@tariff-shield/sdk";

// 1. Configure the connection options
const client = new TariffShieldClient({
  rpcUrl: "https://soroban-testnet.stellar.org",
  contractId: "CBLASRVG7NRAFP2CDPVSF4WTJBKC6L4FKT2XHR3OH7CLICUBPVQ4PBBF", // Replace with your contract ID
  networkPassphrase: "Test SDF Network ; September 2015",
  txTimeoutSeconds: 30,
});

// 2. Load the platform admin keypair (authorized to register importers and accrue yield)
const ADMIN_SECRET = "SA...ADMIN...SECRET...KEY"; // Replace with your actual admin secret
const adminKeypair = Keypair.fromSecret(ADMIN_SECRET);

console.log("TariffShieldClient instantiated successfully.");
console.log(`Admin Public Key: ${adminKeypair.publicKey()}`);
```

---

## Step 2: Registering an Importer

When a new importer signs up, they must be registered both in the off-chain database (via the API) and on-chain (via the Soroban contract).

The registration creates a zero-balance account on-chain and sets the initial collateral requirement.

```typescript
// Generate a new keypair for the importer
const importerKeypair = Keypair.random();
const importerAddress = importerKeypair.publicKey();
console.log(`Generated Importer Address: ${importerAddress}`);

// Define registration details
const bondId = 10123n;
const initialRequiredCollateral = 5000_0000000n; // 5,000 XLM/USDC in stroops (7 decimals)

async function registerNewImporter() {
  console.log("Registering importer on-chain...");
  
  // The platform admin signs and submits the registration transaction
  const response = await client.registerImporter(
    adminKeypair,
    importerAddress,
    bondId,
    initialRequiredCollateral
  );

  console.log(`✅ Importer registered on-chain.`);
  console.log(`Transaction Hash: ${response.txHash}`);
}

registerNewImporter().catch(console.error);
```

### What Happens Behind the Scenes:
*   **On-Chain Contract Storage**: The contract creates a new `Account` struct in its ledger storage, keyed by the importer's Stellar address. This struct initializes the `bond_id` and `required_collateral`, while setting the `collateral_balance`, `reserve_balance`, and `yield_accrued` to `0`.
*   **Off-Chain Database**: The TariffShield API records the importer's metadata (legal name, EIN, business state, and Stellar address) in the `importers` table, logs the bond details in `bond_records`, and tracks the registration transaction in `contract_events`.

---

## Step 3: Depositing Collateral

Once registered, the importer must deposit funds into their **collateral** bucket to meet the initial requirement. 

Before depositing, ensure the importer's Stellar account is funded with XLM to cover transaction fees and the deposit amount. On Testnet, you can fund the account using Friendbot:

```typescript
// Helper to fund the importer's account on Testnet
async function fundImporter() {
  const response = await fetch(`https://friendbot.stellar.org/?addr=${importerAddress}`);
  if (!response.ok) {
    throw new Error("Failed to fund importer account via Friendbot");
  }
  console.log("Importer account funded with Testnet XLM.");
}
```

Now, perform the collateral deposit:

```typescript
async function depositImporterCollateral() {
  await fundImporter();

  const depositAmount = 5000_0000000n; // 5,000 XLM/USDC in stroops

  console.log("Depositing collateral...");
  // The importer signs the transaction to authorize transferring tokens to the contract
  const response = await client.depositCollateral(
    importerKeypair,  // Signer (pays fees and authorizes transfer)
    importerAddress,  // Importer account being credited
    importerAddress,  // Source of the funds
    depositAmount     // Amount in stroops
  );

  console.log(`✅ Collateral deposited.`);
  console.log(`Transaction Hash: ${response.txHash}`);
  console.log(`Verify on Stellar Expert: https://stellar.expert/explorer/testnet/tx/${response.txHash}`);
}

depositImporterCollateral().catch(console.error);
```

### Transaction Signing Flow:
1. The SDK builds a transaction invoking the contract's `deposit_collateral` function.
2. The transaction is simulated against the Soroban RPC server to generate the required ledger footprint and fee resource estimates.
3. The importer signs the prepared transaction with their private key, authorizing both the Soroban invocation and the underlying token transfer.
4. The transaction is submitted to the Stellar network and finalized.

---

## Step 4: Depositing Reserve

To protect against sudden tariff spikes, the importer can maintain an auto-top-up pool by depositing funds into their **reserve** bucket.

```typescript
async function depositImporterReserve() {
  const reserveAmount = 2500_0000000n; // 2,500 XLM/USDC in stroops

  console.log("Depositing reserve...");
  const response = await client.depositReserve(
    importerKeypair,  // Signer
    importerAddress,  // Importer account being credited
    importerAddress,  // Source of the funds
    reserveAmount     // Amount in stroops
  );

  console.log(`✅ Reserve deposited.`);
  console.log(`Transaction Hash: ${response.txHash}`);
}

depositImporterReserve().catch(console.error);
```

### Understanding the Buckets:
Both buckets map directly to the importer's `Account` entry on the ledger:
*   **Collateral Balance (`collateral_balance`)**: Locked funds. The importer cannot withdraw these if the withdrawal would cause the balance to fall below `required_collateral`.
*   **Reserve Balance (`reserve_balance`)**: Liquid funds. These are yield-bearing and can be withdrawn at any time or automatically drawn into the collateral bucket during a tariff spike.

---

## Step 5: Handling a Tariff Spike & Auto-Top-Up

When a tariff spike occurs (e.g., due to a new trade policy), the importer's required collateral increases. If the required collateral exceeds the active collateral balance, the `autoTopUp` function can be invoked to automatically move funds from the reserve bucket to the collateral bucket.

### 1. Simulate the Tariff Spike (API Call)
We upload a new tariff CSV to the API. The API recomputes the required collateral and updates it on-chain via the platform admin.

```typescript
async function simulateTariffSpike(importerId: string, jwtToken: string) {
  console.log("Uploading tariff CSV to simulate tariff spike...");
  
  const response = await fetch(`http://localhost:3002/importers/${importerId}/upload-tariff-csv`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${jwtToken}`,
    },
    body: JSON.stringify({
      filename: "tariff_spike.csv",
      lineItems: [
        {
          htsCode: "8517.13.00", // Smart phones
          value: 500000,         // $500,000 import value
          dutyRate: 0.15,        // 15% duty rate (spike)
        }
      ]
    }),
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(`Tariff upload failed: ${data.error}`);
  }

  console.log(`Tariff spike processed. New Required Collateral: ${data.requiredCollateralStroops} stroops`);
  return BigInt(data.requiredCollateralStroops);
}
```

### 2. Update the Requirement Directly via the SDK

`upload-tariff-csv` is only a convenience wrapper — behind the scenes it calls the platform admin's `setRequiredCollateral`. When you already know the new requirement (or want to skip the backend), call the same method directly:

```typescript
async function setImporterRequirement(newRequired: bigint) {
  // The oracle admin signs. The first signer is the primary signer that pays fees,
  // and its public key is used as the on-chain `caller`.
  const result = await client.setRequiredCollateral(
    [adminKeypair],   // signers (pass every key when the update needs multi-sig)
    importerAddress,  // importer whose requirement is being updated
    newRequired,      // new required collateral, in stroops
    undefined,        // priceOracleContract — see below
    false,            // bypassRateLimit — see below
    false             // emergency — see below
  );

  console.log(`✅ Required collateral updated in tx ${result.txHash}`);
}

setImporterRequirement(7500_0000000n).catch(console.error);
```

#### Optional parameters

**`priceOracleContract?: string`** — An optional price-oracle contract ID used to fetch the USDC/USD rate for adjusting the new value. When supplied, the contract reads the rate from *that* oracle; when omitted, it falls back to the contract's configured default oracle (if any), otherwise applies `newRequired` 1:1. Pass it to pin a specific feed for the update:

```typescript
await client.setRequiredCollateral(
  [adminKeypair],
  importerAddress,
  7500_0000000n,
  "CAS3GD...ORACLE_CONTRACT_ID" // adjust newRequired by this oracle's USDC/USD rate
);
```

**`bypassRateLimit?: boolean`** (default `false`) — Requirement updates are normally throttled to **one per 24 hours** per importer. Set this to `true` to skip that cooldown (e.g., a legitimate mid-day correction). It still requires the standard oracle admin key.

**`emergency?: boolean`** (default `false`) — Marks the update as an emergency override. This path must be signed by the **emergency oracle admin** (a different key from the standard oracle admin), also skips the rate limit, and emits an `EmergencyOracleUpdate` event. Reserve it for urgent risk events; ordinary tariff spikes should leave it `false`.

> **72-hour dispute window.** Every successful `setRequiredCollateral` opens a 72-hour window on the importer's account (`account.disputeExpiresAt` is set 72 hours ahead, `account.disputeRaised` is reset, and `account.preDisputeRequired` records the previous value). The importer can then call `raiseDispute()` once, and the platform admin resolves it with `resolveDispute(signer, importer, accept)`. See [Step 7.3](#73-raising-and-resolving-a-dispute) and the [Dispute Resolution guide](./guides/dispute-resolution.md) for the full flow.

### 3. Trigger Auto-Top-Up and Verify
Once the requirement has increased on-chain, we call `autoTopUp()` to close the collateral gap using the reserve.

```typescript
async function handleSpikeAndTopUp(importerId: string, jwtToken: string) {
  // 1. Trigger the tariff spike on-chain via the API
  const newRequired = await simulateTariffSpike(importerId, jwtToken);

  // 2. Fetch the account state before top-up
  let account = await client.getAccount(importerAddress);
  console.log(`Before Auto-Top-Up:`);
  console.log(`  Collateral: ${account.collateralBalance} stroops`);
  console.log(`  Required:   ${account.requiredCollateral} stroops`);
  console.log(`  Reserve:    ${account.reserveBalance} stroops`);

  // 3. Trigger auto-top-up (permissionless: anyone can call this and pay gas)
  console.log("Triggering auto-top-up...");
  const topUpResult = await client.autoTopUp(importerKeypair, importerAddress);
  console.log(`✅ Auto-top-up completed. Moved ${topUpResult.result} stroops.`);

  // 4. Verify the new balance state
  account = await client.getAccount(importerAddress);
  console.log(`After Auto-Top-Up:`);
  console.log(`  Collateral: ${account.collateralBalance} stroops`);
  console.log(`  Required:   ${account.requiredCollateral} stroops`);
  console.log(`  Reserve:    ${account.reserveBalance} stroops`);
}
```

---

## Step 6: Accruing Yield

Yield on the collateral and reserve balances is simulated based on Franklin Templeton's BENJI tokenized T-bill. The surety admin periodically triggers yield accrual on-chain.

```typescript
async function accrueImporterYield() {
  // In a production environment, this is calculated based on the APY formula:
  // Yield = Balance * APY * (Elapsed Time / 365 Days)
  // For this demo, the surety admin accrues a flat 15 XLM/USDC (150,000,000 stroops)
  const yieldAmount = 15_0000000n; 

  console.log("Accruing yield...");
  // Only the authorized platform admin can call accrueYield
  const response = await client.accrueYield(
    adminKeypair,
    importerAddress,
    yieldAmount
  );

  console.log(`✅ Yield accrued.`);
  console.log(`Transaction Hash: ${response.txHash}`);

  // Read the updated account state to verify
  const account = await client.getAccount(importerAddress);
  console.log(`Updated Yield Accrued: ${account.yieldAccrued} stroops`);
}

accrueImporterYield().catch(console.error);
```

### Yield Rate Calculation Formula:
The yield rate is calculated off-chain using the following formula:

$$\Delta Y = B \times R_{\text{apy}} \times \frac{\Delta t}{31,536,000}$$

Where:
*   $\Delta Y$ is the new yield to accrue (in stroops).
*   $B$ is the total eligible balance ($\text{collateral\_balance} + \text{reserve\_balance}$).
*   $R_{\text{apy}}$ is the annualized yield rate (e.g., `0.045` for 4.5% APY).
*   $\Delta t$ is the elapsed time in seconds since the last accrual.
*   `31,536,000` is the number of seconds in a 365-day year.

---

## Step 7: Admin Handover, Disputes & Collateral History

Steps 1–6 cover the importer-facing lifecycle. The SDK also exposes the administrative and audit surface of the contract: reading the configured addresses, handing the platform admin role to a new key, contesting (and resolving) an oracle-set collateral change, and replaying the on-chain collateral audit trail.

### 7.1 Inspecting contract configuration

`getAdmin`, `getSurety`, and `getToken` are read-only simulations that return the addresses recorded at `initialize`.

```typescript
async function printContractConfig() {
  const [admin, surety, token] = await Promise.all([
    client.getAdmin(),
    client.getSurety(),
    client.getToken(),
  ]);

  console.log(`Admin:  ${admin}`);
  console.log(`Surety: ${surety}`);
  console.log(`Token:  ${token}`);
}

printContractConfig().catch(console.error);
```

### 7.2 Transferring the admin role

`transferAdmin` hands the platform admin role to a new address. The current admin signs the handoff; the new admin is effective immediately and an `admin_transferred` event is emitted.

```typescript
async function handOverAdmin(newAdminAddress: string) {
  const result = await client.transferAdmin(adminKeypair, newAdminAddress);
  console.log(`✅ Admin transferred in tx ${result.txHash}`);

  // Confirm the new value on-chain
  console.log(`Current admin: ${await client.getAdmin()}`);
}

// handOverAdmin("G...NEW_ADMIN_PUBLIC_KEY");
```

### 7.3 Raising and resolving a dispute

When `setRequiredCollateral` raises the requirement, it opens a 72-hour window in which the importer can contest the new value. `raiseDispute` is signed by the importer; `resolveDispute` is signed by the platform admin and takes an `accept` flag — `true` keeps the new oracle value, `false` reverts to the pre-dispute value.

```typescript
async function disputeCollateral() {
  // 1. Importer contests the new requirement (only while the window is open).
  const raised = await client.raiseDispute(importerKeypair, importerAddress);
  console.log(`Dispute raised in tx ${raised.txHash}`);

  // 2. Platform admin upholds the dispute and reverts to the pre-dispute value.
  const resolved = await client.resolveDispute(adminKeypair, importerAddress, false);
  console.log(`Dispute resolved in tx ${resolved.txHash}`);

  const account = await client.getAccount(importerAddress);
  console.log(`Required collateral is now ${account.requiredCollateral} stroops`);
}

disputeCollateral().catch(console.error);
```

### 7.4 Reading the collateral history

`getCollateralHistory` returns the rolling on-chain audit trail of `required_collateral` changes — useful for showing an importer exactly when (and to what) their requirement moved.

```typescript
async function printCollateralHistory() {
  const history = await client.getCollateralHistory(importerAddress);
  for (const entry of history) {
    const at = new Date(Number(entry.timestamp) * 1000).toISOString();
    console.log(`${at}: required collateral = ${entry.value} stroops`);
  }
}

printCollateralHistory().catch(console.error);
```

See [Dispute Resolution](./guides/dispute-resolution.md) for the full dispute state machine and the common mistakes to avoid when calling `raiseDispute` / `resolveDispute`.
