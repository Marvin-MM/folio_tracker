import "./bootstrap-env";
import { and, eq } from "drizzle-orm";
import { db, dbConnection, type AppDatabase } from "./index";
import {
  aiModels,
  aiProviders,
  aiQuotaSettings,
  aiRoutingRules,
  type AiAdapterType,
  type AiTaskProfile,
} from "./schema";

interface DefaultProviderSeed {
  readonly slug: string;
  readonly displayName: string;
  readonly adapterType: AiAdapterType;
  readonly baseUrl: string;
}

interface DefaultModelSeed {
  readonly providerSlug: string;
  readonly modelId: string;
  readonly displayName: string;
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  readonly effectiveTpmCap: number | null;
  readonly supportsTools: boolean;
  readonly supportsStructuredOutput: boolean;
  readonly logsPromptsForTraining: boolean;
  readonly isEnabled?: boolean;
}

interface DefaultRoutingRuleSeed {
  readonly taskProfile: AiTaskProfile;
  readonly providerSlug: string;
  readonly modelId: string;
  readonly priority: number;
  readonly maxEstimatedInputTokens: number | null;
  readonly allowPromptLoggingModels: boolean;
  readonly isEnabled?: boolean;
}

export const DEFAULT_AI_PROVIDERS: readonly DefaultProviderSeed[] = [
  {
    slug: "groq",
    displayName: "Groq",
    adapterType: "groq",
    baseUrl: "https://api.groq.com/openai/v1",
  },
  {
    slug: "nvidia_nim",
    displayName: "NVIDIA NIM",
    adapterType: "openai_compatible",
    baseUrl: "https://integrate.api.nvidia.com/v1",
  },
  {
    slug: "openrouter",
    displayName: "OpenRouter",
    adapterType: "openai_compatible",
    baseUrl: "https://openrouter.ai/api/v1",
  },
  {
    slug: "google_gemini",
    displayName: "Google Gemini",
    adapterType: "google",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  },
];

export const DEFAULT_AI_MODELS: readonly DefaultModelSeed[] = [
  {
    providerSlug: "groq",
    modelId: "qwen/qwen3.8-27b",
    displayName: "Qwen 3.8 27B (Groq)",
    contextWindow: 131_072,
    maxOutputTokens: 8_192,
    effectiveTpmCap: 8_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    logsPromptsForTraining: false,
  },
  {
    providerSlug: "groq",
    modelId: "openai/gpt-oss-120b",
    displayName: "GPT-OSS 120B (Groq)",
    contextWindow: 131_072,
    maxOutputTokens: 8_192,
    effectiveTpmCap: 8_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    logsPromptsForTraining: false,
  },
  {
    providerSlug: "groq",
    modelId: "openai/gpt-oss-20b",
    displayName: "GPT-OSS 20B (Groq)",
    contextWindow: 131_072,
    maxOutputTokens: 8_192,
    effectiveTpmCap: 8_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    logsPromptsForTraining: false,
  },
  {
    providerSlug: "groq",
    modelId: "meta-llama/llama-prompt-guard-2-22m",
    displayName: "Llama Prompt Guard 2 22M",
    contextWindow: 512,
    maxOutputTokens: 64,
    effectiveTpmCap: 15_000,
    supportsTools: false,
    supportsStructuredOutput: false,
    logsPromptsForTraining: false,
  },
  {
    providerSlug: "nvidia_nim",
    modelId: "nvidia/nemotron-3.5-lightning-30b-a3b",
    displayName: "Nemotron 3.5 Lightning 30B (NIM)",
    contextWindow: 131_072,
    maxOutputTokens: 8_192,
    effectiveTpmCap: 60_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    logsPromptsForTraining: false,
  },
  {
    providerSlug: "nvidia_nim",
    modelId: "nvidia/nemotron-3-ultra-550b-a55b",
    displayName: "Nemotron 3 Ultra 550B (NIM)",
    contextWindow: 131_072,
    maxOutputTokens: 8_192,
    effectiveTpmCap: 60_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    logsPromptsForTraining: false,
  },
  {
    providerSlug: "openrouter",
    modelId: "openai/gpt-4.1-mini",
    displayName: "GPT-4.1 Mini (OpenRouter)",
    contextWindow: 128_000,
    maxOutputTokens: 16_384,
    effectiveTpmCap: 120_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    logsPromptsForTraining: false,
  },
  {
    providerSlug: "openrouter",
    modelId: "meta-llama/llama-3.3-70b-instruct:free",
    displayName: "Llama 3.3 70B Free (OpenRouter)",
    contextWindow: 131_072,
    maxOutputTokens: 8_192,
    effectiveTpmCap: 40_000,
    supportsTools: true,
    supportsStructuredOutput: false,
    logsPromptsForTraining: true,
  },
  {
    providerSlug: "openrouter",
    modelId: "nvidia/nemotron-3.5-lightning:free",
    displayName: "Nemotron 3.5 Lightning Free (OpenRouter)",
    contextWindow: 131_072,
    maxOutputTokens: 8_192,
    effectiveTpmCap: 60_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    logsPromptsForTraining: true,
  },
  {
    providerSlug: "openrouter",
    modelId: "google/gemma-4-26b-a4b-it:free",
    displayName: "Gemma 4 26B A4B Free (OpenRouter)",
    contextWindow: 262_144,
    maxOutputTokens: 8_192,
    effectiveTpmCap: 60_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    logsPromptsForTraining: true,
  },
  {
    providerSlug: "openrouter",
    modelId: "nvidia/nemotron-3-ultra-550b-a55b:free",
    displayName: "Nemotron 3 Ultra 550B Free (OpenRouter)",
    contextWindow: 131_072,
    maxOutputTokens: 8_192,
    effectiveTpmCap: 40_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    logsPromptsForTraining: true,
  },
  {
    providerSlug: "openrouter",
    modelId: "google/gemma-4-31b-it:free",
    displayName: "Gemma 4 31B Free (OpenRouter)",
    contextWindow: 262_144,
    maxOutputTokens: 8_192,
    effectiveTpmCap: 40_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    logsPromptsForTraining: true,
  },
  {
    providerSlug: "openrouter",
    modelId: "nvidia/nemotron-3.5-super-vl:free",
    displayName: "Nemotron 3.5 Super VL Free (OpenRouter)",
    contextWindow: 1_000_000,
    maxOutputTokens: 8_192,
    effectiveTpmCap: 40_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    logsPromptsForTraining: true,
  },
  {
    providerSlug: "openrouter",
    modelId: "baidu/ernie-5.5-flash-preview:free",
    displayName: "ERNIE 5.5 Flash Preview Free (OpenRouter)",
    contextWindow: 1_000_000,
    maxOutputTokens: 8_192,
    effectiveTpmCap: 40_000,
    supportsTools: true,
    supportsStructuredOutput: false,
    logsPromptsForTraining: true,
    isEnabled: false,
  },
  {
    providerSlug: "google_gemini",
    modelId: "gemini-2.5-flash",
    displayName: "Gemini 2.5 Flash",
    contextWindow: 1_000_000,
    maxOutputTokens: 8_192,
    effectiveTpmCap: 250_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    logsPromptsForTraining: false,
  },
  {
    providerSlug: "google_gemini",
    modelId: "gemini-2.5-pro",
    displayName: "Gemini 2.5 Pro",
    contextWindow: 1_000_000,
    maxOutputTokens: 8_192,
    effectiveTpmCap: 125_000,
    supportsTools: true,
    supportsStructuredOutput: true,
    logsPromptsForTraining: false,
  },
];

export const DEFAULT_AI_ROUTING_RULES: readonly DefaultRoutingRuleSeed[] = [
  // fast_router: ultra-low latency Groq for short turns (<2,500 tokens), overflowing cleanly
  {
    taskProfile: "fast_router",
    providerSlug: "groq",
    modelId: "openai/gpt-oss-20b",
    priority: 10,
    maxEstimatedInputTokens: 2_500,
    allowPromptLoggingModels: false,
  },
  {
    taskProfile: "fast_router",
    providerSlug: "groq",
    modelId: "qwen/qwen3.8-27b",
    priority: 20,
    maxEstimatedInputTokens: 2_500,
    allowPromptLoggingModels: false,
  },
  {
    taskProfile: "fast_router",
    providerSlug: "google_gemini",
    modelId: "gemini-2.5-flash",
    priority: 30,
    maxEstimatedInputTokens: 64_000,
    allowPromptLoggingModels: false,
  },
  {
    taskProfile: "fast_router",
    providerSlug: "nvidia_nim",
    modelId: "nvidia/nemotron-3.5-lightning-30b-a3b",
    priority: 40,
    maxEstimatedInputTokens: 48_000,
    allowPromptLoggingModels: false,
  },
  {
    taskProfile: "fast_router",
    providerSlug: "openrouter",
    modelId: "openai/gpt-4.1-mini",
    priority: 50,
    maxEstimatedInputTokens: 80_000,
    allowPromptLoggingModels: false,
  },
  // Curated OpenRouter :free fallbacks (Option A privacy-first: allowPromptLoggingModels=false until explicitly enabled)
  {
    taskProfile: "fast_router",
    providerSlug: "openrouter",
    modelId: "nvidia/nemotron-3.5-lightning:free",
    priority: 60,
    maxEstimatedInputTokens: 64_000,
    allowPromptLoggingModels: false,
  },
  {
    taskProfile: "fast_router",
    providerSlug: "openrouter",
    modelId: "google/gemma-4-26b-a4b-it:free",
    priority: 70,
    maxEstimatedInputTokens: 120_000,
    allowPromptLoggingModels: false,
  },

  // reasoning_planner: Groq for concise planning, Gemini/NIM for medium-to-large workspaces
  {
    taskProfile: "reasoning_planner",
    providerSlug: "groq",
    modelId: "qwen/qwen3.8-27b",
    priority: 10,
    maxEstimatedInputTokens: 2_500,
    allowPromptLoggingModels: false,
  },
  {
    taskProfile: "reasoning_planner",
    providerSlug: "google_gemini",
    modelId: "gemini-2.5-flash",
    priority: 20,
    maxEstimatedInputTokens: 120_000,
    allowPromptLoggingModels: false,
  },
  {
    taskProfile: "reasoning_planner",
    providerSlug: "nvidia_nim",
    modelId: "nvidia/nemotron-3-ultra-550b-a55b",
    priority: 30,
    maxEstimatedInputTokens: 48_000,
    allowPromptLoggingModels: false,
  },
  {
    taskProfile: "reasoning_planner",
    providerSlug: "openrouter",
    modelId: "openai/gpt-4.1-mini",
    priority: 40,
    maxEstimatedInputTokens: 100_000,
    allowPromptLoggingModels: false,
  },
  {
    taskProfile: "reasoning_planner",
    providerSlug: "openrouter",
    modelId: "nvidia/nemotron-3-ultra-550b-a55b:free",
    priority: 50,
    maxEstimatedInputTokens: 96_000,
    allowPromptLoggingModels: false,
  },
  {
    taskProfile: "reasoning_planner",
    providerSlug: "openrouter",
    modelId: "google/gemma-4-31b-it:free",
    priority: 60,
    maxEstimatedInputTokens: 120_000,
    allowPromptLoggingModels: false,
  },

  // research_synthesizer: heavy multi-page synthesis, bypasses Groq 8K TPM cap completely
  {
    taskProfile: "research_synthesizer",
    providerSlug: "google_gemini",
    modelId: "gemini-2.5-flash",
    priority: 10,
    maxEstimatedInputTokens: 120_000,
    allowPromptLoggingModels: false,
  },
  {
    taskProfile: "research_synthesizer",
    providerSlug: "nvidia_nim",
    modelId: "nvidia/nemotron-3-ultra-550b-a55b",
    priority: 20,
    maxEstimatedInputTokens: 56_000,
    allowPromptLoggingModels: false,
  },
  {
    taskProfile: "research_synthesizer",
    providerSlug: "openrouter",
    modelId: "openai/gpt-4.1-mini",
    priority: 30,
    maxEstimatedInputTokens: 100_000,
    allowPromptLoggingModels: false,
  },
  {
    taskProfile: "research_synthesizer",
    providerSlug: "openrouter",
    modelId: "nvidia/nemotron-3.5-super-vl:free",
    priority: 40,
    maxEstimatedInputTokens: 200_000,
    allowPromptLoggingModels: false,
  },
  {
    taskProfile: "research_synthesizer",
    providerSlug: "openrouter",
    modelId: "baidu/ernie-5.5-flash-preview:free",
    priority: 50,
    maxEstimatedInputTokens: 200_000,
    allowPromptLoggingModels: false,
    isEnabled: false,
  },

  // prompt_guard: dedicated Groq Llama Prompt Guard 2 22M classifier
  {
    taskProfile: "prompt_guard",
    providerSlug: "groq",
    modelId: "meta-llama/llama-prompt-guard-2-22m",
    priority: 10,
    maxEstimatedInputTokens: 512,
    allowPromptLoggingModels: false,
  },
];

export interface SeedAiDefaultsSummary {
  readonly providersCreated: number;
  readonly modelsCreated: number;
  readonly routingRulesCreated: number;
  readonly quotaSettingsCreated: boolean;
}

/**
 * Idempotently seeds default AI providers, model catalogs, starter Task Profile
 * routing chains, and platform fair-usage quota settings without overwriting
 * existing operator customizations.
 */
export async function seedAiDefaults(
  database: AppDatabase = db
): Promise<SeedAiDefaultsSummary> {
  return database.transaction(async (tx) => {
    let providersCreated = 0;
    let modelsCreated = 0;
    let routingRulesCreated = 0;

    const providerIdsBySlug = new Map<string, string>();

    for (const provider of DEFAULT_AI_PROVIDERS) {
      const [existing] = await tx
        .select({ id: aiProviders.id })
        .from(aiProviders)
        .where(eq(aiProviders.slug, provider.slug))
        .limit(1);

      if (existing) {
        providerIdsBySlug.set(provider.slug, existing.id);
        continue;
      }

      const [inserted] = await tx
        .insert(aiProviders)
        .values({
          slug: provider.slug,
          displayName: provider.displayName,
          adapterType: provider.adapterType,
          baseUrl: provider.baseUrl,
          isEnabled: true,
        })
        .returning({ id: aiProviders.id });

      if (inserted) {
        providerIdsBySlug.set(provider.slug, inserted.id);
        providersCreated += 1;
      }
    }

    const modelIdsByCompositeKey = new Map<string, string>();

    for (const model of DEFAULT_AI_MODELS) {
      const providerId = providerIdsBySlug.get(model.providerSlug);
      if (!providerId) continue;

      const [existing] = await tx
        .select({ id: aiModels.id })
        .from(aiModels)
        .where(
          and(
            eq(aiModels.providerId, providerId),
            eq(aiModels.modelId, model.modelId)
          )
        )
        .limit(1);

      const compositeKey = `${model.providerSlug}::${model.modelId}`;
      if (existing) {
        modelIdsByCompositeKey.set(compositeKey, existing.id);
        continue;
      }

      const [inserted] = await tx
        .insert(aiModels)
        .values({
          providerId,
          modelId: model.modelId,
          displayName: model.displayName,
          contextWindow: model.contextWindow,
          maxOutputTokens: model.maxOutputTokens,
          effectiveTpmCap: model.effectiveTpmCap,
          supportsTools: model.supportsTools,
          supportsStructuredOutput: model.supportsStructuredOutput,
          logsPromptsForTraining: model.logsPromptsForTraining,
          isEnabled: model.isEnabled ?? true,
        })
        .returning({ id: aiModels.id });

      if (inserted) {
        modelIdsByCompositeKey.set(compositeKey, inserted.id);
        modelsCreated += 1;
      }
    }

    for (const rule of DEFAULT_AI_ROUTING_RULES) {
      const modelRowId = modelIdsByCompositeKey.get(
        `${rule.providerSlug}::${rule.modelId}`
      );
      if (!modelRowId) continue;

      const [existing] = await tx
        .select({ id: aiRoutingRules.id })
        .from(aiRoutingRules)
        .where(
          and(
            eq(aiRoutingRules.taskProfile, rule.taskProfile),
            eq(aiRoutingRules.modelRowId, modelRowId)
          )
        )
        .limit(1);

      if (existing) continue;

      await tx.insert(aiRoutingRules).values({
        taskProfile: rule.taskProfile,
        modelRowId,
        priority: rule.priority,
        maxEstimatedInputTokens: rule.maxEstimatedInputTokens,
        allowPromptLoggingModels: rule.allowPromptLoggingModels,
        isEnabled: rule.isEnabled ?? true,
      });
      routingRulesCreated += 1;
    }

    const [existingQuota] = await tx
      .select({ id: aiQuotaSettings.id })
      .from(aiQuotaSettings)
      .where(eq(aiQuotaSettings.id, "default"))
      .limit(1);

    let quotaSettingsCreated = false;
    if (!existingQuota) {
      await tx.insert(aiQuotaSettings).values({
        id: "default",
        dailyStandardTurns: 40,
        dailyResearchRuns: 5,
        maxStepsPerTurn: 6,
      });
      quotaSettingsCreated = true;
    }

    return {
      providersCreated,
      modelsCreated,
      routingRulesCreated,
      quotaSettingsCreated,
    };
  });
}

const isDirectEntry =
  typeof process !== "undefined" &&
  process.argv[1] !== undefined &&
  process.argv[1].endsWith("seed-ai-defaults.ts");

if (isDirectEntry) {
  dbConnection.pragmasReady
    .then(() => seedAiDefaults(db))
    .then((summary) => {
      console.log("Seeded AI defaults:", JSON.stringify(summary));
      dbConnection.client.close();
    })
    .catch((error: unknown) => {
      console.error("Failed to seed AI defaults:", error);
      dbConnection.client.close();
      process.exit(1);
    });
}
