/**
 * Typed SDK errors.
 *
 * Every error the SDK throws extends SdkError, so callers can catch one type
 * for all SDK failures. When the failure carries a contract error code, the
 * SDK throws a ContractError (or a subclass) instead of a generic SdkError.
 */

export class SdkError extends Error {
  /** Underlying cause (for example the RPC error), when available. */
  public readonly cause?: unknown;

  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'SdkError';
    this.cause = cause;
  }
}

/** Error codes defined by the TariffShield contract (contracts/tariff-shield/src/errors.rs). */
export enum ContractErrorCode {
  NotInitialized = 1,
  AlreadyInitialized = 2,
  ImporterNotRegistered = 3,
  ImporterAlreadyRegistered = 4,
  InvalidAmount = 5,
  CollateralBelowRequired = 6,
  AccountFrozen = 7,
  NotAnAdmin = 8,
  ProposalNotFound = 9,
  ProposalExpired = 10,
  AlreadyVoted = 11,
  StaleOracleError = 12,
  RateLimitExceededError = 13,
  OracleCallFailed = 14,
  UnauthorizedRole = 15,
  UnauthorizedEmergencyOverride = 16,
  CollateralCapExceeded = 17,
  NoDisputeWindow = 18,
  DisputeAlreadyRaised = 19,
  NoActiveDispute = 20,
  InvalidSignatureSet = 21,
  InsufficientSignatures = 22,
}

/** A failure reported by the contract with a known error code. */
export class ContractError extends SdkError {
  public readonly code: ContractErrorCode;

  constructor(code: ContractErrorCode, detail?: string) {
    const name = ContractErrorCode[code];
    super(`Contract error ${name} (#${code})${detail ? `: ${detail}` : ''}`);
    this.name = 'ContractError';
    this.code = code;
  }
}

/** The importer's account is frozen (contract error #7). */
export class AccountFrozenError extends ContractError {
  constructor(detail?: string) {
    super(ContractErrorCode.AccountFrozen, detail);
    this.name = 'AccountFrozenError';
  }
}

const CONTRACT_ERROR_PATTERN = /Error\(Contract, #(\d+)\)/;

/**
 * Builds the most specific error for a failure message. A message containing a
 * known contract error (for example `Error(Contract, #7)`) becomes a
 * ContractError or subclass. Anything else becomes a generic SdkError.
 */
export function toSdkError(message: string, cause?: unknown): SdkError {
  const match = CONTRACT_ERROR_PATTERN.exec(message);
  if (match) {
    const code = Number(match[1]);
    if (ContractErrorCode[code] !== undefined) {
      if (code === ContractErrorCode.AccountFrozen) {
        return new AccountFrozenError(message);
      }
      return new ContractError(code as ContractErrorCode, message);
    }
  }
  return new SdkError(message, cause);
}
