import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  Address,
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  rpc,
  nativeToScVal,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import {
  COMPATIBILITY_MATRIX,
  CompatibilityError,
  checkCompatibility,
  type ContractVersionRange,
} from './compatibility.js';
import { SdkError, toSdkError } from './errors.js';

export * from './errors.js';

export interface TariffShieldAccount {
  bondId: bigint;
  collateralBalance: bigint;
  requiredCollateral: bigint;
  reserveBalance: bigint;
  yieldAccrued: bigint;
  isClawbacked: boolean;
  collateralLastUpdated: bigint;
  // #336 — dispute window fields
  disputeExpiresAt: bigint;
  preDisputeRequired: bigint;
  disputeRaised: boolean;
  // #326 / #331 — oracle update tracking
  oracleLastUpdated: bigint;
}

// #331 — one entry in the on-chain collateral audit trail
export interface CollateralHistoryEntry {
  value: bigint;
  timestamp: bigint;
}

export interface InvokeResult<T> {
  txHash: string;
  result: T;
  /** Ledger the transaction was included in — pairs with applicationOrder to uniquely identify the event. */
  ledgerSequence: number;
  /** Transaction's position within its ledger. */
  applicationOrder: number;
}

export interface TariffShieldApiOptions {
  baseUrl: string;
  apiKey?: string;
  sessionToken?: string;
}

export class TariffShieldApiClient {
  private readonly baseUrl: string;
  public readonly apiKey?: string;
  public readonly sessionToken?: string;

  constructor(opts: TariffShieldApiOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/$/, '');
    this.apiKey = opts.apiKey;
    this.sessionToken = opts.sessionToken;
  }

  getHeaders(): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (this.apiKey) {
      headers['X-Api-Key'] = this.apiKey;
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    } else if (this.sessionToken) {
      headers['Authorization'] = `Bearer ${this.sessionToken}`;
    }
    return headers;
  }

  async request<T>(path: string, init?: RequestInit): Promise<T> {
    const url = `${this.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
    const headers = {
      ...this.getHeaders(),
      ...(init?.headers as Record<string, string> | undefined),
    };
    const res = await fetch(url, { ...init, headers });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      throw new Error((body as any).error || `Request failed with status ${res.status}`);
    }
    return res.json() as Promise<T>;
  }

  async getImporter(importerId: string) {
    return this.request(`/importers/${importerId}`);
  }

  async getCollateralHistory(importerId: string) {
    return this.request(`/importers/${importerId}/collateral-history`);
  }

  async createDepositSchedule(
    importerId: string,
    data: { cadence: 'weekly' | 'monthly'; amountStroops: string; bucket?: string; startDate?: string }
  ) {
    return this.request(`/importers/${importerId}/deposit-schedule`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async scheduleWithdrawal(
    importerId: string,
    data: { amountStroops: string; targetDate: string; targetAddress?: string }
  ) {
    return this.request(`/importers/${importerId}/scheduled-withdrawals`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async createApiKey(data: { label?: string; scopes?: string[]; rateLimitPerMin?: number; expiresInDays?: number }) {
    return this.request('/account/api-keys', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async listApiKeys() {
    return this.request('/account/api-keys');
  }

  async revokeApiKey(keyId: string) {
    return this.request(`/account/api-keys/${keyId}/revoke`, {
      method: 'POST',
    });
  }

  async createWebhookSubscription(
    importerId: string,
    data: { targetUrl: string; eventTypes: ('deposit' | 'top_up' | 'clawback')[] }
  ) {
    return this.request(`/importers/${importerId}/webhook-subscriptions`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async listWebhookSubscriptions(importerId: string, eventType?: string) {
    const query = eventType ? `?eventType=${encodeURIComponent(eventType)}` : '';
    return this.request(`/importers/${importerId}/webhook-subscriptions${query}`);
  }

  async deleteWebhookSubscription(importerId: string, subId: string) {
    return this.request(`/importers/${importerId}/webhook-subscriptions/${subId}`, {
      method: 'DELETE',
    });
  }

  async listWebhookDeliveries(
    importerId: string,
    opts?: { subscriptionId?: string; limit?: number }
  ) {
    const params = new URLSearchParams();
    if (opts?.subscriptionId) params.set('subscriptionId', opts.subscriptionId);
    if (opts?.limit) params.set('limit', String(opts.limit));
    const query = params.toString() ? `?${params.toString()}` : '';
    return this.request(`/importers/${importerId}/webhook-deliveries${query}`);
  }
}

export interface TariffShieldClientOptions {
  rpcUrl?: string;
  contractId?: string;
  networkPassphrase?: string;
  /** Optional: REST API endpoint URL */
  apiUrl?: string;
  /** Optional: API key for authenticating REST API calls (#995) */
  apiKey?: string;
  /** Optional: Session token for authenticating REST API calls */
  sessionToken?: string;
  /** Optional: allow tests to override the timeout. */
  txTimeoutSeconds?: number;
  /** Optional: custom rpc.Server instance */
  server?: rpc.Server;
  /** Optional: SDK version string for compatibility checking (defaults to "0.1.0") */
  sdkVersion?: string;
  /** Optional: skip automatic contract compatibility verification on startup */
  skipCompatibilityCheck?: boolean;
}

const DEFAULT_FEE = '1000000'; // 0.1 XLM — generous for Soroban invocations

// Soroban contract IDs are 56-character StrKeys: a 'C' version byte followed by 55 base32 chars.
const SOROBAN_CONTRACT_ID_PATTERN = /^C[A-Z2-7]{55}$/;

function isValidRpcUrl(value: unknown): value is string {
  return typeof value === 'string' && (value.startsWith('http://') || value.startsWith('https://'));
}

function isValidContractId(value: unknown): value is string {
  return typeof value === 'string' && SOROBAN_CONTRACT_ID_PATTERN.test(value);
}

/**
 * Raised when the contract's return value does not have the shape the SDK expects. The message names the
 * method and the field, so a malformed or upgraded contract fails with a clear error instead of a BigInt
 * coercion TypeError (#548).
 */
export class TariffShieldShapeError extends Error {
  constructor(
    public readonly method: string,
    public readonly field: string,
    detail: string
  ) {
    super(`${method}: unexpected response shape at "${field}": ${detail}`);
    this.name = 'TariffShieldShapeError';
  }
}

type RawRecord = Record<string, unknown>;

function describeValue(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function asRecord(raw: unknown, method: string, field: string): RawRecord {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new TariffShieldShapeError(method, field, `expected an object, got ${describeValue(raw)}`);
  }
  return raw as RawRecord;
}

/**
 * Reads an integer field. `optional` fields default to 0 when absent; required fields throw when absent or
 * not an integer. Accepts a bigint, a safe integer, or a decimal string, the forms scValToNative produces.
 */
function readInteger(obj: RawRecord, method: string, field: string, optional: boolean): bigint {
  const value = obj[field];
  if (value === undefined || value === null) {
    if (optional) return 0n;
    throw new TariffShieldShapeError(method, field, 'required field is missing');
  }
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return BigInt(value);
  throw new TariffShieldShapeError(method, field, `expected an integer, got ${describeValue(value)}`);
}

/** Reads a boolean field; optional fields default to false when absent. */
function readBoolean(obj: RawRecord, method: string, field: string, optional: boolean): boolean {
  const value = obj[field];
  if (value === undefined || value === null) {
    if (optional) return false;
    throw new TariffShieldShapeError(method, field, 'required field is missing');
  }
  if (typeof value !== 'boolean') {
    throw new TariffShieldShapeError(method, field, `expected a boolean, got ${describeValue(value)}`);
  }
  return value;
}

/**
 * Validates the native form of `get_account` (contract `TariffShieldAccount`). Expected fields:
 * bond_id, collateral_balance, required_collateral, reserve_balance, yield_accrued, is_clawbacked and
 * collateral_last_updated are required. dispute_expires_at, pre_dispute_required, dispute_raised and
 * oracle_last_updated are optional, because older contract builds do not return them (they default to 0 / false).
 */
export function parseAccountShape(raw: unknown): TariffShieldAccount {
  const method = 'get_account';
  const obj = asRecord(raw, method, '(root)');
  return {
    bondId: readInteger(obj, method, 'bond_id', false),
    collateralBalance: readInteger(obj, method, 'collateral_balance', false),
    requiredCollateral: readInteger(obj, method, 'required_collateral', false),
    reserveBalance: readInteger(obj, method, 'reserve_balance', false),
    yieldAccrued: readInteger(obj, method, 'yield_accrued', false),
    isClawbacked: readBoolean(obj, method, 'is_clawbacked', false),
    collateralLastUpdated: readInteger(obj, method, 'collateral_last_updated', false),
    disputeExpiresAt: readInteger(obj, method, 'dispute_expires_at', true),
    preDisputeRequired: readInteger(obj, method, 'pre_dispute_required', true),
    disputeRaised: readBoolean(obj, method, 'dispute_raised', true),
    oracleLastUpdated: readInteger(obj, method, 'oracle_last_updated', true),
  };
}

/**
 * Validates the native form of `get_collateral_history`: an array of `{ value, timestamp }` records, both
 * required per entry.
 */
export function parseCollateralHistoryShape(raw: unknown): CollateralHistoryEntry[] {
  const method = 'get_collateral_history';
  if (!Array.isArray(raw)) {
    throw new TariffShieldShapeError(method, '(root)', `expected an array, got ${describeValue(raw)}`);
  }
  return raw.map((entry, index) => {
    const obj = asRecord(entry, method, `[${index}]`);
    return {
      value: readInteger(obj, method, 'value', false),
      timestamp: readInteger(obj, method, 'timestamp', false),
    };
  });
}

/**
 * Wraps the deployed TariffShield Soroban contract.
 *
 * Each write method is async and returns the testnet tx hash plus the parsed
 * return value. Read methods (get_account, get_admin, get_surety, get_token)
 * are simulated only — no signing, no submission.
 */
export class TariffShieldClient {
  private readonly server: rpc.Server;
  private readonly contract: Contract;
  private readonly networkPassphrase: string;
  private readonly txTimeoutSeconds: number;
  private readonly compatibilityPromise: Promise<void> | null;
  public readonly api?: TariffShieldApiClient;

  constructor(opts: TariffShieldClientOptions) {
    if (opts.rpcUrl !== undefined && !isValidRpcUrl(opts.rpcUrl)) {
      throw new Error(
        `Invalid rpcUrl: expected a non-empty string starting with "http://" or "https://", received ${JSON.stringify(opts.rpcUrl)}`
      );
    }
    if (opts.contractId !== undefined && !isValidContractId(opts.contractId)) {
      throw new Error(
        `Invalid contractId: expected a 56-character Soroban contract ID (C... strkey), received ${JSON.stringify(opts.contractId)}`
      );
    }

    if (opts.apiUrl) {
      this.api = new TariffShieldApiClient({
        baseUrl: opts.apiUrl,
        apiKey: opts.apiKey,
        sessionToken: opts.sessionToken,
      });
    }

    this.server =
      opts.server ?? (opts.rpcUrl ? new rpc.Server(opts.rpcUrl, { allowHttp: opts.rpcUrl.startsWith('http://') }) : (null as any));
    this.contract = opts.contractId ? new Contract(opts.contractId) : (null as any);
    this.networkPassphrase = opts.networkPassphrase ?? '';
    this.txTimeoutSeconds = opts.txTimeoutSeconds ?? 30;

    if (!opts.skipCompatibilityCheck && this.contract) {
      const sdkVer = opts.sdkVersion ?? '0.1.0';
      this.compatibilityPromise = (async () => {
        try {
          const contractVer = await this.version();
          checkCompatibility(contractVer, sdkVer);
        } catch (err) {
          if (err instanceof CompatibilityError) {
            throw err;
          }
        }
      })();
    } else {
      this.compatibilityPromise = null;
    }
  }

  // ----- Write methods (sign + submit) -----

  async initialize(
    signer: Keypair,
    admin: string,
    surety: string,
    token: string
  ): Promise<InvokeResult<null>> {
    return this.invokeAndSubmit(signer, 'initialize', [
      addressToScVal(admin),
      addressToScVal(surety),
      addressToScVal(token),
    ]);
  }

  async registerImporter(
    signer: Keypair,
    importer: string,
    bondId: bigint,
    requiredCollateral: bigint
  ): Promise<InvokeResult<null>> {
    return this.invokeAndSubmit(signer, 'register_importer', [
      addressToScVal(importer),
      nativeToScVal(bondId, { type: 'u64' }),
      nativeToScVal(requiredCollateral, { type: 'i128' }),
    ]);
  }

  async depositCollateral(
    signer: Keypair,
    importer: string,
    from: string,
    amount: bigint
  ): Promise<InvokeResult<null>> {
    return this.invokeAndSubmit(signer, 'deposit_collateral', [
      addressToScVal(importer),
      addressToScVal(from),
      nativeToScVal(amount, { type: 'i128' }),
    ]);
  }

  async depositReserve(
    signer: Keypair,
    importer: string,
    from: string,
    amount: bigint
  ): Promise<InvokeResult<null>> {
    return this.invokeAndSubmit(signer, 'deposit_reserve', [
      addressToScVal(importer),
      addressToScVal(from),
      nativeToScVal(amount, { type: 'i128' }),
    ]);
  }

  async setRequiredCollateral(
    signers: Keypair[],
    importer: string,
    newRequired: bigint,
    priceOracleContract?: string,
    bypassRateLimit?: boolean,
    emergency?: boolean
  ): Promise<InvokeResult<null>> {
    const primarySigner = signers[0];
    if (!primarySigner) {
      throw new SdkError('At least one signer is required for setRequiredCollateral');
    }
    const args = [
      addressToScVal(primarySigner.publicKey()),
      addressToScVal(importer),
      nativeToScVal(newRequired, { type: 'i128' }),
    ];

    if (priceOracleContract) {
      args.push(nativeToScVal({ Some: addressToScVal(priceOracleContract) }, { type: 'option' }));
    } else {
      args.push(nativeToScVal(null, { type: 'option' }));
    }

    args.push(nativeToScVal(bypassRateLimit ?? false, { type: 'bool' }));
    args.push(nativeToScVal(emergency ?? false, { type: 'bool' }));

    return this.invokeAndSubmitMulti(signers, 'set_required_collateral', args, primarySigner);
  }

  async autoTopUp(signer: Keypair, importer: string): Promise<InvokeResult<bigint>> {
    return this.invokeAndSubmit(signer, 'auto_top_up', [addressToScVal(importer)]);
  }

  async withdrawCollateral(
    signer: Keypair,
    importer: string,
    to: string,
    amount: bigint
  ): Promise<InvokeResult<null>> {
    return this.invokeAndSubmit(signer, 'withdraw_collateral', [
      addressToScVal(importer),
      addressToScVal(to),
      nativeToScVal(amount, { type: 'i128' }),
    ]);
  }

  async accrueYield(
    signer: Keypair,
    importer: string,
    amount: bigint
  ): Promise<InvokeResult<null>> {
    return this.invokeAndSubmit(signer, 'accrue_yield', [
      addressToScVal(importer),
      nativeToScVal(amount, { type: 'i128' }),
    ]);
  }

  async clawback(signer: Keypair, importer: string): Promise<InvokeResult<bigint>> {
    return this.invokeAndSubmit(signer, 'clawback', [addressToScVal(importer)]);
  }

  /**
   * Transfer the platform admin role to a new address.
   * The current admin (signer) authorizes the handoff on-chain; the new admin
   * becomes effective immediately and an `admin_transferred` event is emitted.
   */
  async transferAdmin(signer: Keypair, newAdmin: string): Promise<InvokeResult<null>> {
    return this.invokeAndSubmit(signer, 'transfer_admin', [addressToScVal(newAdmin)]);
  }

  // #336 — importer formally disputes the most recent oracle-set required_collateral.
  // Must be called within the 72-hour window opened by set_required_collateral.
  async raiseDispute(signer: Keypair, importer: string): Promise<InvokeResult<null>> {
    return this.invokeAndSubmit(signer, 'raise_dispute', [addressToScVal(importer)]);
  }

  // #336 — platform admin resolves an open dispute.
  // accept=true keeps the new oracle value; accept=false reverts to pre-dispute value.
  async resolveDispute(
    signer: Keypair,
    importer: string,
    accept: boolean
  ): Promise<InvokeResult<null>> {
    return this.invokeAndSubmit(signer, 'resolve_dispute', [
      addressToScVal(importer),
      nativeToScVal(accept, { type: 'bool' }),
    ]);
  }

  // ----- Read methods (simulate only) -----

  async getAccount(importer: string): Promise<TariffShieldAccount> {
    const raw = await this.simulate('get_account', [addressToScVal(importer)]);
    return parseAccountShape(scValToNative(raw));
  }

  // #331 — return the rolling on-chain audit trail of required_collateral changes.
  async getCollateralHistory(importer: string): Promise<CollateralHistoryEntry[]> {
    const raw = await this.simulate('get_collateral_history', [addressToScVal(importer)]);
    return parseCollateralHistoryShape(scValToNative(raw));
  }

  async getAdmin(): Promise<string> {
    const raw = await this.simulate('get_admin', []);
    return scValToNative(raw) as string;
  }

  async getSurety(): Promise<string> {
    const raw = await this.simulate('get_surety', []);
    return scValToNative(raw) as string;
  }

  async getToken(): Promise<string> {
    const raw = await this.simulate('get_token', []);
    return scValToNative(raw) as string;
  }

  async getOracleSigners(): Promise<string[]> {
    const raw = await this.simulate('get_oracle_signers', []);
    const scArray = scValToNative(raw) as string[];
    return scArray;
  }

  async updateOracleSigners(
    signer: Keypair,
    newSigners: string[],
    approvals: string[]
  ): Promise<InvokeResult<void>> {
    const scNewSigners = nativeToScVal(newSigners.map((s) => new Address(s)));
    const scApprovals = nativeToScVal(approvals.map((s) => new Address(s)));
    return this.invokeAndSubmit(signer, 'update_oracle_signers', [scNewSigners, scApprovals]);
  }

  async version(): Promise<string> {
    const raw = await this.simulate('version', []);
    return scValToNative(raw) as string;
  }


  // ----- Internals -----

  /** Prepares a transaction; simulation failures become typed errors (see errors.ts). */
  private async prepareOrThrow(tx: ReturnType<TransactionBuilder['build']>) {
    try {
      return await this.server.prepareTransaction(tx);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw toSdkError(message, err);
    }
  }

  private async simulate(method: string, args: xdr.ScVal[]): Promise<xdr.ScVal> {
    if (this.compatibilityPromise && method !== 'version') {
      await this.compatibilityPromise;
    }
    // Use the contract owner address as a stand-in source — read-only simulation does not require this account to exist.
    // Per @stellar/stellar-sdk, build a transaction with a no-op source account loaded from RPC.
    const sourceAccount = await this.server.getAccount(
      'GBEB3ISGEGXFENDBEK6WCHNAJUXL4CMEPMTC3MCJ4A4NQAF6TTLLFPFD'
    );
    const tx = new TransactionBuilder(sourceAccount, {
      fee: DEFAULT_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.contract.call(method, ...args))
      .setTimeout(30)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw toSdkError(`simulate ${method} failed: ${sim.error}`);
    }
    if (!sim.result?.retval) {
      throw new SdkError(`simulate ${method} returned no value`);
    }
    return sim.result.retval;
  }

  private async invokeAndSubmitMulti<T>(
    signers: Keypair[],
    method: string,
    args: xdr.ScVal[],
    primary: Keypair
  ): Promise<InvokeResult<T>> {
    const account = await this.server.getAccount(primary.publicKey());
    const tx = new TransactionBuilder(account, {
      fee: DEFAULT_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.contract.call(method, ...args))
      .setTimeout(this.txTimeoutSeconds)
      .build();

    const prepared = await this.prepareOrThrow(tx);
    for (const signer of signers) {
      prepared.sign(signer);
    }
    const sendResponse = await this.server.sendTransaction(prepared);
    if (sendResponse.status === 'ERROR') {
      throw new SdkError(`send failed: ${JSON.stringify(sendResponse.errorResult)}`);
    }
    const txHash = sendResponse.hash;

    let txResult = await this.server.getTransaction(txHash);
    const deadline = Date.now() + 60_000;
    while (txResult.status === 'NOT_FOUND' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1500));
      txResult = await this.server.getTransaction(txHash);
    }
    if (txResult.status !== 'SUCCESS') {
      throw new SdkError(`tx ${txHash} status=${txResult.status}`);
    }
    const retval = txResult.returnValue;
    const parsed = (retval ? scValToNative(retval) : null) as T;
    return {
      txHash,
      result: parsed,
      ledgerSequence: txResult.ledger,
      applicationOrder: txResult.applicationOrder,
    };
  }

  private async invokeAndSubmit<T>(
    signer: Keypair,
    method: string,
    args: xdr.ScVal[]
  ): Promise<InvokeResult<T>> {
    const account = await this.server.getAccount(signer.publicKey());
    const tx = new TransactionBuilder(account, {
      fee: DEFAULT_FEE,
      networkPassphrase: this.networkPassphrase,
    })
      .addOperation(this.contract.call(method, ...args))
      .setTimeout(this.txTimeoutSeconds)
      .build();

    const prepared = await this.prepareOrThrow(tx);
    prepared.sign(signer);
    const sendResponse = await this.server.sendTransaction(prepared);
    if (sendResponse.status === 'ERROR') {
      throw new SdkError(`send failed: ${JSON.stringify(sendResponse.errorResult)}`);
    }
    const txHash = sendResponse.hash;

    let txResult = await this.server.getTransaction(txHash);
    const deadline = Date.now() + 60_000;
    while (txResult.status === 'NOT_FOUND' && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 1500));
      txResult = await this.server.getTransaction(txHash);
    }
    if (txResult.status !== 'SUCCESS') {
      throw new SdkError(
        `tx ${txHash} status=${txResult.status} (${(txResult as { resultXdr?: { toXDR(format: string): string } }).resultXdr?.toXDR('base64') ?? 'no xdr'})`
      );
    }

    const retval = txResult.returnValue;
    const parsed = (retval ? scValToNative(retval) : null) as T;
    return {
      txHash,
      result: parsed,
      ledgerSequence: txResult.ledger,
      applicationOrder: txResult.applicationOrder,
    };
  }
}

function addressToScVal(addr: string): xdr.ScVal {
  return new Address(addr).toScVal();
}

/**
 * Verifies an incoming TariffShield webhook request signature.
 *
 * @param payload Raw HTTP request body string or Buffer
 * @param signatureHeader X-TariffShield-Signature header value (e.g. t=1234567,v1=abcdef...)
 * @param secret Webhook subscription secret key
 * @param toleranceSeconds Max allowed age in seconds to prevent replay attacks (default 300s)
 */
export function verifyWebhookSignature(
  payload: string | Buffer,
  signatureHeader: string,
  secret: string,
  toleranceSeconds = 300
): boolean {
  if (!signatureHeader || !secret) return false;

  const parts = signatureHeader.split(',');
  let timestampStr: string | null = null;
  let signature: string | null = null;

  for (const part of parts) {
    const [key, value] = part.split('=');
    if (key === 't') timestampStr = value ?? null;
    if (key === 'v1') signature = value ?? null;
  }

  if (!timestampStr || !signature) return false;

  const timestamp = parseInt(timestampStr, 10);
  if (isNaN(timestamp)) return false;

  if (toleranceSeconds > 0) {
    const now = Math.floor(Date.now() / 1000);
    if (Math.abs(now - timestamp) > toleranceSeconds) {
      return false;
    }
  }

  const body = typeof payload === 'string' ? payload : payload.toString('utf8');
  const signedPayload = `${timestampStr}.${body}`;

  const expected = Buffer.from(createHmac('sha256', secret).update(signedPayload).digest('hex'));
  const received = Buffer.from(signature);
  // timingSafeEqual throws on unequal lengths, so the length check must short-circuit first
  return expected.length === received.length && timingSafeEqual(expected, received);
}

export {
  Keypair,
  Networks,
  COMPATIBILITY_MATRIX,
  CompatibilityError,
  checkCompatibility,
  type ContractVersionRange,
};
