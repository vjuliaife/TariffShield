/**
 * Tests for field-encryption key derivation (#560).
 *
 * Proves getKey() derives per-version keys with HKDF-SHA256 (rather than a single
 * unsalted SHA-256 digest), that keys are 32 bytes and deterministic per
 * (FIELD_ENCRYPTION_KEY, version) pair, that distinct versions derive distinct
 * keys, and that pre-migration ciphertext (no `kdf` marker) still decrypts.
 *
 * Run via: node --import tsx/esm --test src/__tests__/integration/field-encryption-kdf.test.ts
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { EncryptedValue } from '../../lib/field-encryption.js';

const FIELD_KEY = 'integration-test-field-encryption-key-32-chars';
process.env.FIELD_ENCRYPTION_KEY ??= FIELD_KEY;

const { getKey, encryptField, decryptField } = await import('../../lib/field-encryption.js');
const { env } = await import('../../config/env.js');

// Independently reproduce the legacy pre-#560 derivation for comparison.
function legacyKey(version: number): Buffer {
  return crypto.createHash('sha256').update(`${FIELD_KEY}:v${version}`).digest();
}

// Build a pre-#560 ciphertext envelope: legacy-derived key, no `kdf` marker.
function encryptLegacy(plaintext: string, version: number): EncryptedValue {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', legacyKey(version), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    key_version: version,
  };
}

describe('field-encryption HKDF key derivation (#560)', () => {
  it('derives a 32-byte AES-256 key', () => {
    assert.equal(getKey(1).length, 32);
  });

  it('is deterministic for a given (rawKey, version) pair', () => {
    assert.ok(getKey(1).equals(getKey(1)));
  });

  it('derives different keys for different key_versions', () => {
    assert.ok(!getKey(1).equals(getKey(2)));
  });

  it('matches an independent HKDF-SHA256 derivation', () => {
    const expected = Buffer.from(
      crypto.hkdfSync(
        'sha256',
        Buffer.from(FIELD_KEY, 'utf8'),
        Buffer.alloc(0),
        'tariffshield:field-encryption:v1',
        32
      )
    );
    assert.ok(getKey(1).equals(expected));
  });

  it('no longer derives keys with the single SHA-256 digest', () => {
    assert.ok(!getKey(1).equals(legacyKey(1)));
  });

  it('round-trips ciphertext written with the HKDF-derived key', () => {
    const value = encryptField('12-3456789');
    assert.equal(value.kdf, 'hkdf-sha256');
    assert.equal(decryptField(value), '12-3456789');
  });

  it('still decrypts legacy key_version 1 ciphertext written before the migration', () => {
    const legacy = encryptLegacy('98-7654321', 1);
    assert.equal(decryptField(legacy), '98-7654321');
  });

  it('preserves the FIELD_ENCRYPTION_KEY minimum-length guard', () => {
    const original = env.FIELD_ENCRYPTION_KEY;
    try {
      env.FIELD_ENCRYPTION_KEY = 'too-short';
      assert.throws(() => getKey(1), /at least 32 characters/);
    } finally {
      env.FIELD_ENCRYPTION_KEY = original;
    }
  });
});
