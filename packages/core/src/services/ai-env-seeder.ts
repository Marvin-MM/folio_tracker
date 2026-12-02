import "@repo/db/bootstrap-env";
import { and, eq } from "drizzle-orm";
import { db, dbConnection, type AppDatabase } from "@repo/db";
import {
  seedAiDefaults,
  type SeedAiDefaultsSummary,
} from "@repo/db/seed-ai-defaults";
import { aiProviderCredentials, aiProviders } from "@repo/db/schema";
import {
  encryptSecret,
  parseMasterKey,
} from "../security/secret-vault";

export const ENV_BOOTSTRAP_CREDENTIAL_LABEL = "Env Bootstrap (Free)";

export interface EnvProviderKeyMapping {
  readonly envVar: string;
  readonly providerSlug: string;
  readonly rpmLimit: number | null;
  readonly tpmLimit: number | null;
}

export const ENV_PROVIDER_KEY_MAPPINGS: readonly EnvProviderKeyMapping[] = [
  {
    envVar: "GROQ_API_KEY",
    providerSlug: "groq",
    rpmLimit: 30,
    tpmLimit: 8_000,
  },
  {
    envVar: "NVIDIA_API_KEY",
    providerSlug: "nvidia_nim",
    rpmLimit: 40,
    tpmLimit: 60_000,
  },
  {
    envVar: "GEMINI_API_KEY",
    providerSlug: "google_gemini",
    rpmLimit: 15,
    tpmLimit: 250_000,
  },
  {
    envVar: "OPENROUTER_API_KEY",
    providerSlug: "openrouter",
    rpmLimit: 20,
    tpmLimit: 40_000,
  },
];

export type EnvSeedItemAction =
  | "created"
  | "updated"
  | "unchanged"
  | "skipped_missing_env"
  | "skipped_provider_missing";

export interface EnvCredentialSeedItemResult {
  readonly envVar: string;
  readonly providerSlug: string;
  readonly action: EnvSeedItemAction;
  /** Strictly the last 4 characters — plaintext keys are NEVER returned or logged. */
  readonly keyLast4: string | null;
}

export interface SeedAiCredentialsFromEnvSummary {
  readonly defaults: SeedAiDefaultsSummary;
  readonly results: readonly EnvCredentialSeedItemResult[];
  readonly createdCount: number;
  readonly updatedCount: number;
  readonly unchangedCount: number;
}

export interface SeedAiCredentialsFromEnvOptions {
  readonly database?: AppDatabase;
  readonly env?: Record<string, string | undefined>;
  readonly encryptionKey?: string;
  /**
   * When true, updates the `"Env Bootstrap (Free)"` slot if its `keyLast4`
   * differs from the env value. Never touches operator-created credentials
   * with other labels.
   */
  readonly syncBootstrapSlot?: boolean;
}

/**
 * Idempotently reads provider API keys from environment variables, encrypts
 * each with AES-256-GCM using `AI_SECRETS_ENCRYPTION_KEY`, and upserts a
 * `platform_free` credential slot labeled `"Env Bootstrap (Free)"`.
 *
 * SECURITY INVARIANTS:
 * - Never logs, throws, or returns plaintext API keys.
 * - Never overwrites or disables operator-managed credentials with other labels.
 */
export async function seedAiCredentialsFromEnv(
  options: SeedAiCredentialsFromEnvOptions = {}
): Promise<SeedAiCredentialsFromEnvSummary> {
  const database = options.database ?? db;
  const env = options.env ?? process.env;
  const syncBootstrapSlot = options.syncBootstrapSlot ?? true;

  const rawMasterKey = options.encryptionKey ?? env.AI_SECRETS_ENCRYPTION_KEY;
  // Fail closed upfront before opening a transaction if the master key is invalid
  parseMasterKey(rawMasterKey);

  const defaults = await seedAiDefaults(database);
  const results: EnvCredentialSeedItemResult[] = [];
  let createdCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;

  await database.transaction(async (tx) => {
    for (const mapping of ENV_PROVIDER_KEY_MAPPINGS) {
      const rawKey = env[mapping.envVar]?.trim();
      if (!rawKey) {
        results.push({
          envVar: mapping.envVar,
          providerSlug: mapping.providerSlug,
          action: "skipped_missing_env",
          keyLast4: null,
        });
        continue;
      }

      const [provider] = await tx
        .select({ id: aiProviders.id })
        .from(aiProviders)
        .where(eq(aiProviders.slug, mapping.providerSlug))
        .limit(1);

      if (!provider) {
        results.push({
          envVar: mapping.envVar,
          providerSlug: mapping.providerSlug,
          action: "skipped_provider_missing",
          keyLast4: null,
        });
        continue;
      }

      const [existingBootstrap] = await tx
        .select({
          id: aiProviderCredentials.id,
          keyLast4: aiProviderCredentials.keyLast4,
        })
        .from(aiProviderCredentials)
        .where(
          and(
            eq(aiProviderCredentials.providerId, provider.id),
            eq(aiProviderCredentials.label, ENV_BOOTSTRAP_CREDENTIAL_LABEL),
            eq(aiProviderCredentials.scope, "platform_free")
          )
        )
        .limit(1);

      const candidateLast4 = rawKey.slice(-4);

      if (existingBootstrap) {
        if (!syncBootstrapSlot || existingBootstrap.keyLast4 === candidateLast4) {
          unchangedCount += 1;
          results.push({
            envVar: mapping.envVar,
            providerSlug: mapping.providerSlug,
            action: "unchanged",
            keyLast4: existingBootstrap.keyLast4,
          });
          continue;
        }

        const encrypted = encryptSecret(rawKey, rawMasterKey);
        await tx
          .update(aiProviderCredentials)
          .set({
            encryptedApiKey: encrypted.ciphertext,
            keyIv: encrypted.iv,
            keyAuthTag: encrypted.authTag,
            keyLast4: encrypted.keyLast4,
            updatedAt: Date.now(),
          })
          .where(eq(aiProviderCredentials.id, existingBootstrap.id));

        updatedCount += 1;
        results.push({
          envVar: mapping.envVar,
          providerSlug: mapping.providerSlug,
          action: "updated",
          keyLast4: encrypted.keyLast4,
        });
        continue;
      }

      const encrypted = encryptSecret(rawKey, rawMasterKey);
      await tx.insert(aiProviderCredentials).values({
        providerId: provider.id,
        label: ENV_BOOTSTRAP_CREDENTIAL_LABEL,
        scope: "platform_free",
        ownerUserId: null,
        encryptedApiKey: encrypted.ciphertext,
        keyIv: encrypted.iv,
        keyAuthTag: encrypted.authTag,
        keyLast4: encrypted.keyLast4,
        weight: 100,
        rpmLimit: mapping.rpmLimit,
        tpmLimit: mapping.tpmLimit,
        isEnabled: true,
      });

      createdCount += 1;
      results.push({
        envVar: mapping.envVar,
        providerSlug: mapping.providerSlug,
        action: "created",
        keyLast4: encrypted.keyLast4,
      });
    }
  });

  return {
    defaults,
    results,
    createdCount,
    updatedCount,
    unchangedCount,
  };
}

const isDirectEntry =
  typeof process !== "undefined" &&
  process.argv[1] !== undefined &&
  process.argv[1].endsWith("ai-env-seeder.ts");

if (isDirectEntry) {
  dbConnection.pragmasReady
    .then(() => seedAiCredentialsFromEnv({ database: db }))
    .then((summary) => {
      // Output contains ONLY sanitized metadata and last-4 digits; never plaintext keys.
      console.log(
        "Seeded encrypted AI credentials from env:",
        JSON.stringify(summary)
      );
      dbConnection.client.close();
    })
    .catch((error: unknown) => {
      console.error(
        "Failed to seed encrypted AI credentials from env:",
        error instanceof Error ? error.message : "Unknown error"
      );
      dbConnection.client.close();
      process.exit(1);
    });
}
