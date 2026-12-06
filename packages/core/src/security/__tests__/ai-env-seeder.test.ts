import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDbConnection, type DbConnection } from "@repo/db";
import { MIGRATIONS_DIR } from "@repo/db/migrations";
import { aiProviderCredentials, aiProviders } from "@repo/db/schema";
import { decryptSecret, encryptSecret } from "../secret-vault";
import {
  ENV_BOOTSTRAP_CREDENTIAL_LABEL,
  seedAiCredentialsFromEnv,
} from "../../services/ai-env-seeder";

const TEST_MASTER_KEY =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

describe("seedAiCredentialsFromEnv — AES-256-GCM encrypted env bootstrap", () => {
  let conn: DbConnection;

  beforeAll(async () => {
    conn = createDbConnection({ url: ":memory:" });
    await conn.enableForeignKeys();
    await migrate(conn.db, { migrationsFolder: MIGRATIONS_DIR });
  });

  afterAll(() => {
    conn.client.close();
  });

  it("encrypts all 4 provider env keys idempotently without returning plaintext or overwriting manual slots", async () => {
    const fakeEnv = {
      AI_SECRETS_ENCRYPTION_KEY: TEST_MASTER_KEY,
      GROQ_API_KEY: "gsk_test_secret_groq_value_1111",
      NVIDIA_API_KEY: "nvapi-test-secret-nvidia-2222",
      GEMINI_API_KEY: "AIzaSyTestSecretGeminiKey3333",
      OPENROUTER_API_KEY: "sk-or-v1-test-openrouter-4444",
    };

    const first = await seedAiCredentialsFromEnv({
      database: conn.db,
      env: fakeEnv,
    });

    expect(first.createdCount).toBe(4);
    expect(first.updatedCount).toBe(0);

    // Zero plaintext leakage in serialized summary
    const serialized = JSON.stringify(first);
    expect(serialized).not.toContain("gsk_test_secret_groq_value_1111");
    expect(serialized).not.toContain("nvapi-test-secret-nvidia-2222");
    expect(serialized).not.toContain("AIzaSyTestSecretGeminiKey3333");
    expect(serialized).not.toContain("sk-or-v1-test-openrouter-4444");
    expect(serialized).toContain("1111");
    expect(serialized).toContain("4444");

    // Stored ciphertext decrypts cleanly back to original key
    const [groqProvider] = await conn.db
      .select()
      .from(aiProviders)
      .where(eq(aiProviders.slug, "groq"))
      .limit(1);
    expect(groqProvider).toBeDefined();

    const [groqCred] = await conn.db
      .select()
      .from(aiProviderCredentials)
      .where(eq(aiProviderCredentials.providerId, groqProvider!.id))
      .limit(1);
    expect(groqCred?.label).toBe(ENV_BOOTSTRAP_CREDENTIAL_LABEL);
    expect(groqCred?.keyLast4).toBe("1111");
    expect(groqCred?.encryptedApiKey).not.toContain("gsk_test_secret");
    expect(
      decryptSecret(
        groqCred!.encryptedApiKey,
        groqCred!.keyIv,
        groqCred!.keyAuthTag,
        TEST_MASTER_KEY
      )
    ).toBe("gsk_test_secret_groq_value_1111");

    // Add a manual operator key — subsequent env bootstrap MUST preserve it untouched
    const manualEncrypted = encryptSecret("gsk_manual_operator_key_9999", TEST_MASTER_KEY);
    await conn.db.insert(aiProviderCredentials).values({
      providerId: groqProvider!.id,
      label: "Manual Production Key",
      scope: "platform_paid",
      ownerUserId: null,
      encryptedApiKey: manualEncrypted.ciphertext,
      keyIv: manualEncrypted.iv,
      keyAuthTag: manualEncrypted.authTag,
      keyLast4: manualEncrypted.keyLast4,
      weight: 200,
      isEnabled: true,
    });

    // Second run with identical env is a pure no-op
    const second = await seedAiCredentialsFromEnv({
      database: conn.db,
      env: fakeEnv,
    });
    expect(second.createdCount).toBe(0);
    expect(second.updatedCount).toBe(0);
    expect(second.unchangedCount).toBe(4);

    const rotatedKey = "gsk_test_rotated_groq_value_1111";
    const rotated = await seedAiCredentialsFromEnv({
      database: conn.db,
      env: { ...fakeEnv, GROQ_API_KEY: rotatedKey },
    });
    expect(rotated.updatedCount).toBe(1);
    expect(rotated.unchangedCount).toBe(3);
    const [rotatedSlot] = await conn.db.select().from(aiProviderCredentials).where(eq(aiProviderCredentials.id, groqCred!.id));
    expect(rotatedSlot?.keyLast4).toBe("1111");
    expect(decryptSecret(rotatedSlot!.encryptedApiKey, rotatedSlot!.keyIv, rotatedSlot!.keyAuthTag, TEST_MASTER_KEY)).toBe(rotatedKey);
    expect(JSON.stringify(rotated)).not.toContain(rotatedKey);

    // Operator-managed credential still intact
    const allGroqCreds = await conn.db
      .select()
      .from(aiProviderCredentials)
      .where(eq(aiProviderCredentials.providerId, groqProvider!.id));
    expect(allGroqCreds).toHaveLength(2);
    expect(allGroqCreds.some((c) => c.label === "Manual Production Key")).toBe(
      true
    );
  });
});
