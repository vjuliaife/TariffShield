import crypto from 'node:crypto';
import { env } from '../config/env.js';

// AES-256-GCM envelope encryption for high-sensitivity fields (#314).
// In production, FIELD_ENCRYPTION_KEY should be a KMS-derived data key.
// Key rotation: each encrypted value carries a key_version tag so
// re-encryption jobs can identify which records need updating.

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const KEY_BYTES = 32;

// #560 — derive per-version keys with HKDF-SHA256 (RFC 5869) instead of a single
// unsalted SHA-256 pass, which gave materially weaker key-separation guarantees.
// The key version is bound into the HKDF `info` parameter so every version yields
// a distinct, properly domain-separated 32-byte key.
const HKDF_HASH = 'sha256';
const HKDF_INFO_PREFIX = 'tariffshield:field-encryption';

// Envelope marker identifying which KDF produced a value's key. Values written
// before the #560 migration omit this marker and are decrypted with the legacy
// derivation; values written by encryptField always carry it.
const KDF_HKDF_SHA256 = 'hkdf-sha256';

function assertRawKey(raw: string): string {
  if (!raw || raw.length < 32) {
    throw new Error('FIELD_ENCRYPTION_KEY must be at least 32 characters');
  }
  return raw;
}

/**
 * Derive the 32-byte AES-256-GCM key for a key version using HKDF-SHA256.
 * Deterministic for a given (FIELD_ENCRYPTION_KEY, version) pair; distinct
 * versions derive distinct keys.
 */
export function getKey(version: number): Buffer {
  const raw = assertRawKey(env.FIELD_ENCRYPTION_KEY ?? '');
  return Buffer.from(
    crypto.hkdfSync(
      HKDF_HASH,
      Buffer.from(raw, 'utf8'),
      Buffer.alloc(0),
      `${HKDF_INFO_PREFIX}:v${version}`,
      KEY_BYTES
    )
  );
}

// Pre-#560 derivation (single unsalted SHA-256 pass). Retained solely to decrypt
// ciphertext written before this migration so existing values stay readable; the
// re-encryption job (jobs/reencrypt-fields.ts) rewrites them with an HKDF-derived
// key, after which this path can be removed.
function getLegacyKey(version: number): Buffer {
  const raw = assertRawKey(env.FIELD_ENCRYPTION_KEY ?? '');
  return crypto.createHash('sha256').update(`${raw}:v${version}`).digest();
}

export const CURRENT_KEY_VERSION = Number(env.FIELD_ENCRYPTION_KEY_VERSION ?? 1);

export interface EncryptedValue {
  ciphertext: string; // base64
  iv: string; // base64
  tag: string; // base64
  key_version: number;
  kdf?: string; // KDF that derived the key; absent ⇒ legacy pre-#560 value
}

export function encryptField(plaintext: string): EncryptedValue {
  const iv = crypto.randomBytes(IV_BYTES);
  const key = getKey(CURRENT_KEY_VERSION);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    key_version: CURRENT_KEY_VERSION,
    kdf: KDF_HKDF_SHA256,
  };
}

export function decryptField(value: EncryptedValue): string {
  // Values written before the #560 migration carry no `kdf` marker and were keyed
  // with the legacy SHA-256 derivation; everything else uses HKDF-SHA256.
  const key =
    value.kdf === KDF_HKDF_SHA256 ? getKey(value.key_version) : getLegacyKey(value.key_version);
  const iv = Buffer.from(value.iv, 'base64');
  const tag = Buffer.from(value.tag, 'base64');
  const ciphertext = Buffer.from(value.ciphertext, 'base64');
  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(tag);
  return decipher.update(ciphertext).toString('utf8') + decipher.final('utf8');
}

export function encryptFieldToJson(plaintext: string | null | undefined): string | null {
  if (plaintext == null) return null;
  return JSON.stringify(encryptField(plaintext));
}

export function decryptFieldFromJson(json: string | null | undefined): string | null {
  if (json == null) return null;
  return decryptField(JSON.parse(json) as EncryptedValue);
}
