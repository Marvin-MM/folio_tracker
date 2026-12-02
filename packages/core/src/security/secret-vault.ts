import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const AES_ALGORITHM = "aes-256-gcm";
const MASTER_KEY_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

export class SecretVaultConfigError extends Error {
  readonly code = "SECRET_VAULT_NOT_CONFIGURED";
  readonly statusCode = 503;

  constructor(message: string) {
    super(message);
    this.name = "SecretVaultConfigError";
  }
}

export class SecretVaultTamperError extends Error {
  readonly code = "SECRET_VAULT_DECRYPT_FAILED";
  readonly statusCode = 500;

  constructor(message = "Encrypted secret failed integrity verification.") {
    super(message);
    this.name = "SecretVaultTamperError";
  }
}

export interface EncryptedSecretPayload {
  readonly ciphertext: string;
  readonly iv: string;
  readonly authTag: string;
  readonly keyLast4: string;
}

/**
 * Decodes a 32-byte (256-bit) master key supplied as 64-char hex or base64.
 * Fails closed when unset or wrong byte length.
 */
export function parseMasterKey(
  rawMasterKey: string | undefined = process.env.AI_SECRETS_ENCRYPTION_KEY
): Buffer {
  const trimmed = rawMasterKey?.trim();
  if (!trimmed) {
    throw new SecretVaultConfigError(
      "AI_SECRETS_ENCRYPTION_KEY is not configured. Generate a 32-byte key with `openssl rand -hex 32`."
    );
  }

  let decoded: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    decoded = Buffer.from(trimmed, "hex");
  } else if (/^[A-Za-z0-9+/]+=*$/.test(trimmed)) {
    decoded = Buffer.from(trimmed, "base64");
  } else {
    throw new SecretVaultConfigError(
      "AI_SECRETS_ENCRYPTION_KEY must be a 64-character hex string or base64-encoded 32-byte key."
    );
  }

  if (decoded.length !== MASTER_KEY_BYTES) {
    throw new SecretVaultConfigError(
      `AI_SECRETS_ENCRYPTION_KEY must decode to exactly ${MASTER_KEY_BYTES} bytes (received ${decoded.length}).`
    );
  }

  return decoded;
}

export function extractKeyLast4(plaintext: string): string {
  const normalized = plaintext.trim();
  if (normalized.length < 8) {
    return "****";
  }
  return normalized.slice(-4);
}

/**
 * Encrypts a sensitive API key with AES-256-GCM and a fresh cryptographic 12-byte IV.
 */
export function encryptSecret(
  plaintext: string,
  masterKey?: string
): EncryptedSecretPayload {
  const normalized = plaintext.trim();
  if (!normalized) {
    throw new Error("Secret plaintext must not be empty.");
  }

  const key = parseMasterKey(masterKey);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(AES_ALGORITHM, key, iv, {
    authTagLength: AUTH_TAG_BYTES,
  });

  const encrypted = Buffer.concat([
    cipher.update(normalized, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: encrypted.toString("base64"),
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
    keyLast4: extractKeyLast4(normalized),
  };
}

/**
 * Authenticates and decrypts an AES-256-GCM encrypted API key.
 * Rejects any tampered ciphertext, IV, auth tag, or mismatched master key.
 */
export function decryptSecret(
  ciphertext: string,
  iv: string,
  authTag: string,
  masterKey?: string
): string {
  const key = parseMasterKey(masterKey);

  let ciphertextBuf: Buffer;
  let ivBuf: Buffer;
  let authTagBuf: Buffer;
  try {
    ciphertextBuf = Buffer.from(ciphertext, "base64");
    ivBuf = Buffer.from(iv, "base64");
    authTagBuf = Buffer.from(authTag, "base64");
  } catch {
    throw new SecretVaultTamperError();
  }

  if (
    ciphertextBuf.length === 0 ||
    ivBuf.length !== IV_BYTES ||
    authTagBuf.length !== AUTH_TAG_BYTES
  ) {
    throw new SecretVaultTamperError();
  }

  try {
    const decipher = createDecipheriv(AES_ALGORITHM, key, ivBuf, {
      authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAuthTag(authTagBuf);
    const decrypted = Buffer.concat([
      decipher.update(ciphertextBuf),
      decipher.final(),
    ]);
    return decrypted.toString("utf8");
  } catch {
    throw new SecretVaultTamperError();
  }
}
