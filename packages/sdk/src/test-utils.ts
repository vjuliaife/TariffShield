/**
 * Reusable Soroban RPC mocking utilities for TariffShieldClient SDK tests (#519).
 *
 * Usage — construct a client with a mocked server:
 *
 *   import { makeMockServer, scVal } from './test-utils.js';
 *   import { TariffShieldClient } from './index.js';
 *
 *   const server = makeMockServer({
 *     sendStatus: 'PENDING',
 *     getTxStatus: 'SUCCESS',
 *     returnValue: scVal.i128(500n),
 *   });
 *
 *   const client = new TariffShieldClient({
 *     contractId: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
 *     networkPassphrase: 'Test SDF Network ; September 2015',
 *     skipCompatibilityCheck: true,
 *     server,
 *   });
 *
 *   const result = await client.clawback(signer, importerAddress);
 *   // result.result === 500n
 */

import { Address, nativeToScVal, xdr } from '@stellar/stellar-sdk';

// ── ScVal helpers ─────────────────────────────────────────────────────────────

/**
 * Convenience factories for the ScVal types most commonly returned by
 * TariffShield contract methods.
 */
export const scVal = {
  /** Encode a bigint as an i128 ScVal (clawback, auto_top_up amounts). */
  i128: (n: bigint): xdr.ScVal => nativeToScVal(n, { type: 'i128' }),

  /** Encode a bigint as a u64 ScVal (ledger timestamps, bond IDs). */
  u64: (n: bigint): xdr.ScVal => nativeToScVal(n, { type: 'u64' }),

  /** Encode a boolean ScVal. */
  bool: (b: boolean): xdr.ScVal => nativeToScVal(b, { type: 'bool' }),

  /** Encode a Stellar address as an Address ScVal. */
  address: (addr: string): xdr.ScVal => new Address(addr).toScVal(),

  /** The void / null ScVal returned by methods with no return value. */
  void: (): xdr.ScVal => xdr.ScVal.scvVoid(),
};

// ── Simulation response fixtures ──────────────────────────────────────────────

export interface MockSimulationSuccess {
  result: { retval: xdr.ScVal };
  error?: never;
}

export interface MockSimulationError {
  error: string;
  result?: never;
}

/** Build a successful simulateTransaction response with the given return value. */
export function makeSimulationSuccess(
  returnValue: xdr.ScVal = scVal.void(),
): MockSimulationSuccess {
  return { result: { retval: returnValue } };
}

/** Build an error simulateTransaction response (triggers isSimulationError === true). */
export function makeSimulationError(message = 'simulation failed'): MockSimulationError {
  return { error: message };
}

// ── getTransaction response fixtures ─────────────────────────────────────────

export interface MockGetTxSuccess {
  status: 'SUCCESS';
  returnValue: xdr.ScVal;
  ledger: number;
  applicationOrder: number;
  resultXdr?: undefined;
}

export interface MockGetTxNotFound {
  status: 'NOT_FOUND';
}

export interface MockGetTxFailed {
  status: 'FAILED';
  resultXdr?: { toXDR: (format: string) => string };
}

export type MockGetTxResponse = MockGetTxSuccess | MockGetTxNotFound | MockGetTxFailed;

export function makeGetTxSuccess(
  returnValue: xdr.ScVal = scVal.void(),
  ledger = 42,
  applicationOrder = 1,
): MockGetTxSuccess {
  return { status: 'SUCCESS', returnValue, ledger, applicationOrder };
}

export function makeGetTxNotFound(): MockGetTxNotFound {
  return { status: 'NOT_FOUND' };
}

export function makeGetTxFailed(): MockGetTxFailed {
  return { status: 'FAILED' };
}

// ── sendTransaction response fixtures ─────────────────────────────────────────

export interface MockSendTxPending {
  status: 'PENDING';
  hash: string;
  errorResult?: never;
}

export interface MockSendTxError {
  status: 'ERROR';
  hash: string;
  errorResult: { code: string };
}

export type MockSendTxResponse = MockSendTxPending | MockSendTxError;

export function makeSendTxPending(hash = 'mock_tx_hash_0000'): MockSendTxPending {
  return { status: 'PENDING', hash };
}

export function makeSendTxError(hash = 'mock_tx_hash_error'): MockSendTxError {
  return { status: 'ERROR', hash, errorResult: { code: 'tx_failed' } };
}

// ── Mock account fixture ──────────────────────────────────────────────────────

export function makeMockAccount(publicKey: string) {
  return {
    accountId: () => publicKey,
    sequenceNumber: () => '100',
    incrementSequenceNumber() {},
  };
}

// ── Main server factory ───────────────────────────────────────────────────────

export interface MockServerOptions {
  /**
   * Status for sendTransaction. Defaults to 'PENDING'.
   * Pass 'ERROR' to test the send-failed error path.
   */
  sendStatus?: 'PENDING' | 'ERROR';

  /**
   * Status sequence for getTransaction. Defaults to ['SUCCESS'].
   * Pass ['NOT_FOUND', 'SUCCESS'] to simulate one polling iteration.
   * Pass ['FAILED'] to test the failed-tx error path.
   */
  getTxStatuses?: Array<'SUCCESS' | 'NOT_FOUND' | 'FAILED'>;

  /**
   * ScVal that SUCCESS getTransaction responses carry as returnValue.
   * Defaults to scVal.void().
   */
  returnValue?: xdr.ScVal;

  /**
   * Override the tx hash returned by sendTransaction.
   */
  txHash?: string;

  /**
   * Override the simulateTransaction response.
   * Defaults to makeSimulationSuccess(returnValue).
   */
  simulationResponse?: MockSimulationSuccess | MockSimulationError;
}

/**
 * Build a minimal rpc.Server-compatible stub suitable for passing as
 * `TariffShieldClientOptions.server`.
 *
 * All five methods used by TariffShieldClient are stubbed:
 *   getAccount, simulateTransaction, prepareTransaction,
 *   sendTransaction, getTransaction
 */
export function makeMockServer(opts: MockServerOptions = {}) {
  const hash = opts.txHash ?? 'mock_tx_hash_0000';
  const returnValue = opts.returnValue ?? scVal.void();
  const sendStatus = opts.sendStatus ?? 'PENDING';
  const getTxStatuses = opts.getTxStatuses ?? ['SUCCESS'];

  let getTxCallCount = 0;

  const simulationResponse: MockSimulationSuccess | MockSimulationError =
    opts.simulationResponse ?? makeSimulationSuccess(returnValue);

  return {
    getAccount(publicKey: string) {
      return Promise.resolve(makeMockAccount(publicKey));
    },

    simulateTransaction(_tx: unknown) {
      return Promise.resolve(simulationResponse);
    },

    prepareTransaction(tx: unknown) {
      // Return the tx as-is; TariffShieldClient signs it immediately after.
      return Promise.resolve(tx as { sign: (k: unknown) => void });
    },

    sendTransaction(_tx: unknown): Promise<MockSendTxResponse> {
      if (sendStatus === 'ERROR') return Promise.resolve(makeSendTxError(hash));
      return Promise.resolve(makeSendTxPending(hash));
    },

    getTransaction(_hash: string): Promise<MockGetTxResponse> {
      const statusIndex = Math.min(getTxCallCount, getTxStatuses.length - 1);
      const status = getTxStatuses[statusIndex];
      getTxCallCount++;

      if (status === 'NOT_FOUND') return Promise.resolve(makeGetTxNotFound());
      if (status === 'FAILED') return Promise.resolve(makeGetTxFailed());
      return Promise.resolve(makeGetTxSuccess(returnValue));
    },
  };
}
