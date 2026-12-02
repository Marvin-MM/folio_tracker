import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  decryptSecret,
  encryptSecret,
  extractKeyLast4,
  SecretVaultConfigError,
  SecretVaultTamperError,
} from "../secret-vault";

describe("AES-256-GCM Secret Vault", () => {
  const hexKey = randomBytes(32).toString("hex");
  const base64Key = randomBytes(32).toString("base64");
  const otherKey = randomBytes(32).toString("hex");

  it("round-trips secrets with both 64-char hex and 32-byte base64 master keys", () => {
    const plaintext = "gsk_live_phase2_super_secret_token_9876";

    const encHex = encryptSecret(plaintext, hexKey);
    expect(encHex.keyLast4).toBe("9876");
    expect(encHex.ciphertext).not.toContain(plaintext);
    expect(Buffer.from(encHex.iv, "base64").length).toBe(12);
    expect(Buffer.from(encHex.authTag, "base64").length).toBe(16);
    expect(
      decryptSecret(encHex.ciphertext, encHex.iv, encHex.authTag, hexKey)
    ).toBe(plaintext);

    const encB64 = encryptSecret(plaintext, base64Key);
    expect(
      decryptSecret(encB64.ciphertext, encB64.iv, encB64.authTag, base64Key)
    ).toBe(plaintext);
  });

  it("uses a fresh cryptographic 12-byte IV on every call", () => {
    const first = encryptSecret("nvapi-deterministic-plaintext-test", hexKey);
    const second = encryptSecret("nvapi-deterministic-plaintext-test", hexKey);

    expect(first.iv).not.toBe(second.iv);
    expect(first.ciphertext).not.toBe(second.ciphertext);
    expect(first.authTag).not.toBe(second.authTag);
  });

  it("rejects tampered ciphertext, IV, auth tag, or mismatched master key", () => {
    const enc = encryptSecret("sk-or-v1-tamper-check-abcdef", hexKey);

    // Tamper ciphertext byte
    const tamperedCt = Buffer.from(enc.ciphertext, "base64");
    tamperedCt[0] = (tamperedCt[0] ?? 0) ^ 0xff;
    expect(() =>
      decryptSecret(
        tamperedCt.toString("base64"),
        enc.iv,
        enc.authTag,
        hexKey
      )
    ).toThrow(SecretVaultTamperError);

    // Tamper IV byte
    const tamperedIv = Buffer.from(enc.iv, "base64");
    tamperedIv[0] = (tamperedIv[0] ?? 0) ^ 0x01;
    expect(() =>
      decryptSecret(
        enc.ciphertext,
        tamperedIv.toString("base64"),
        enc.authTag,
        hexKey
      )
    ).toThrow(SecretVaultTamperError);

    // Tamper auth tag byte
    const tamperedTag = Buffer.from(enc.authTag, "base64");
    tamperedTag[0] = (tamperedTag[0] ?? 0) ^ 0xaa;
    expect(() =>
      decryptSecret(
        enc.ciphertext,
        enc.iv,
        tamperedTag.toString("base64"),
        hexKey
      )
    ).toThrow(SecretVaultTamperError);

    // Wrong master key
    expect(() =>
      decryptSecret(enc.ciphertext, enc.iv, enc.authTag, otherKey)
    ).toThrow(SecretVaultTamperError);
  });

  it("fails closed when master key is unset or wrong byte length and masks short last4", () => {
    expect(() => encryptSecret("secret-value-1234", "")).toThrow(
      SecretVaultConfigError
    );
    expect(() => encryptSecret("secret-value-1234", "short-key")).toThrow(
      SecretVaultConfigError
    );
    expect(extractKeyLast4("short")).toBe("****");
    expect(extractKeyLast4("gsk_12345678")).toBe("5678");
  });
});
