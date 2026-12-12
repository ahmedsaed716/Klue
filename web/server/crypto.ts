import crypto from 'node:crypto';

const PREFIX = 'enc:v1:';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

/**
 * Derives a 32-byte AES-256 key from MASTER_ENCRYPTION_KEY.
 * Accepts:
 * - 64-character hex string (exact 32 bytes)
 * - 44-character base64 string decoding to 32 bytes
 * - Arbitrary passphrase (SHA-256 derived 32 bytes)
 */
export function deriveAesKey(rawKey: string): Buffer {
  const trimmed = rawKey.trim();
  if (!trimmed) {
    throw new Error('MASTER_ENCRYPTION_KEY is empty');
  }
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  if (/^[A-Za-z0-9+/=]{43,44}$/.test(trimmed)) {
    const decoded = Buffer.from(trimmed, 'base64');
    if (decoded.length === 32) {
      return decoded;
    }
  }
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest();
}

export function isEncryptedPayload(value: string): boolean {
  return value.startsWith(PREFIX);
}

/**
 * Encrypts a locally stored secret using AES-256-GCM.
 * Never call this on environment variables (env vars always take priority as plaintext).
 */
export function encryptSecret(plaintext: string, masterKey: string): string {
  const key = deriveAesKey(masterKey);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypts a locally stored AES-256-GCM secret payload.
 */
export function decryptSecret(payload: string, masterKey: string): string {
  if (!isEncryptedPayload(payload)) {
    throw new Error('Secret payload is not in expected AES-256-GCM format');
  }
  const rest = payload.slice(PREFIX.length);
  const parts = rest.split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted secret payload');
  }
  const [ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const ciphertext = Buffer.from(dataB64, 'base64');

  const key = deriveAesKey(masterKey);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, {
    authTagLength: AUTH_TAG_LENGTH,
  });
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
}
