import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const SCRYPT_KEY_LENGTH = 32;
const SCRYPT_OPTIONS = {
  N: 16384,
  r: 8,
  p: 1,
} as const;

function derivePin(pin: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(pin, salt, SCRYPT_KEY_LENGTH, SCRYPT_OPTIONS, (error, result) => {
      if (error) reject(error);
      else resolve(result);
    });
  });
}

export interface HashedPin {
  hash: string;
  salt: string;
}

/**
 * Derives a per-user salted `scrypt` digest for 4–6 digit Accountability PINs.
 * Uses Node's built-in `crypto` with zero external dependencies.
 */
export async function hashMonthLockPin(pin: string): Promise<HashedPin> {
  const salt = randomBytes(16).toString("hex");
  const derived = await derivePin(pin, salt);
  return {
    hash: derived.toString("hex"),
    salt,
  };
}

/**
 * Constant-time PIN verification resistant to timing side-channels.
 */
export async function verifyMonthLockPin(
  pin: string,
  expectedHash: string,
  salt: string
): Promise<boolean> {
  if (!pin || !expectedHash || !salt) return false;
  try {
    const expectedBuf = Buffer.from(expectedHash, "hex");
    if (expectedBuf.length !== SCRYPT_KEY_LENGTH) return false;
    const candidateBuf = await derivePin(pin, salt);
    return timingSafeEqual(expectedBuf, candidateBuf);
  } catch {
    return false;
  }
}
