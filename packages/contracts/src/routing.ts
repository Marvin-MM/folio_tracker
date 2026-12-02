import { z } from "zod";

export const TASK_PROFILES = [
  "fast_router",
  "reasoning_planner",
  "research_synthesizer",
  "prompt_guard",
] as const;

export const TaskProfileSchema = z.enum(TASK_PROFILES);
export type TaskProfile = z.infer<typeof TaskProfileSchema>;

export const AI_ADAPTER_TYPES = [
  "openai_compatible",
  "groq",
  "google",
] as const;

export const AiAdapterTypeSchema = z.enum(AI_ADAPTER_TYPES);
export type AiAdapterType = z.infer<typeof AiAdapterTypeSchema>;

export const KNOWN_AI_PROVIDER_SLUGS = [
  "groq",
  "nvidia_nim",
  "openrouter",
  "google_gemini",
  "mistral",
  "cerebras",
] as const;

export const AiProviderSlugSchema = z
  .string()
  .trim()
  .min(2)
  .max(64)
  .regex(
    /^[a-z0-9][a-z0-9_-]*$/,
    "Slug must be lowercase alphanumeric, '_' or '-'."
  );

export const CREDENTIAL_SCOPES = [
  "platform_free",
  "platform_paid",
  "user_byok",
] as const;

export const CredentialScopeSchema = z.enum(CREDENTIAL_SCOPES);
export type CredentialScope = z.infer<typeof CredentialScopeSchema>;

export const ADMIN_CREDENTIAL_SCOPES = [
  "platform_free",
  "platform_paid",
] as const;

export const AdminCredentialScopeSchema = z.enum(ADMIN_CREDENTIAL_SCOPES);
export type AdminCredentialScope = z.infer<typeof AdminCredentialScopeSchema>;

export const PROBE_STATUSES = [
  "untested",
  "healthy",
  "no_tools",
  "failed",
] as const;

export const ProbeStatusSchema = z.enum(PROBE_STATUSES);
export type ProbeStatus = z.infer<typeof ProbeStatusSchema>;

export const AiProviderCreateSchema = z.object({
  slug: AiProviderSlugSchema,
  displayName: z.string().trim().min(1, "Display name is required.").max(80),
  adapterType: AiAdapterTypeSchema,
  baseUrl: z
    .string()
    .trim()
    .url("Base URL must be a valid HTTP(S) URL.")
    .refine(
      (url) => url.startsWith("https://") || url.startsWith("http://"),
      "Base URL must use http:// or https://."
    ),
  isEnabled: z.boolean().optional().default(true),
});
export type AiProviderCreateInput = z.infer<typeof AiProviderCreateSchema>;

export const AiProviderUpdateSchema = z.object({
  id: z.string().trim().min(1),
  displayName: z.string().trim().min(1).max(80).optional(),
  adapterType: AiAdapterTypeSchema.optional(),
  baseUrl: z
    .string()
    .trim()
    .url("Base URL must be a valid HTTP(S) URL.")
    .refine(
      (url) => url.startsWith("https://") || url.startsWith("http://"),
      "Base URL must use http:// or https://."
    )
    .optional(),
  isEnabled: z.boolean().optional(),
});
export type AiProviderUpdateInput = z.infer<typeof AiProviderUpdateSchema>;

export const AiCredentialCreateSchema = z.object({
  providerId: z.string().trim().min(1),
  label: z.string().trim().min(1, "Label is required.").max(80),
  scope: AdminCredentialScopeSchema,
  apiKey: z
    .string()
    .trim()
    .min(6, "API key is too short.")
    .max(512, "API key exceeds maximum length."),
  weight: z.number().int().min(1).max(10_000).optional().default(100),
  rpmLimit: z.number().int().positive().max(1_000_000).nullable().optional(),
  rpdLimit: z.number().int().positive().max(100_000_000).nullable().optional(),
  tpmLimit: z.number().int().positive().max(100_000_000).nullable().optional(),
  tpdLimit: z.number().int().positive().max(1_000_000_000).nullable().optional(),
  isEnabled: z.boolean().optional().default(true),
});
export type AiCredentialCreateInput = z.infer<typeof AiCredentialCreateSchema>;

export const AiCredentialUpdateSchema = z.object({
  id: z.string().trim().min(1),
  label: z.string().trim().min(1).max(80).optional(),
  scope: AdminCredentialScopeSchema.optional(),
  apiKey: z.string().trim().min(6).max(512).optional(),
  weight: z.number().int().min(1).max(10_000).optional(),
  rpmLimit: z.number().int().positive().max(1_000_000).nullable().optional(),
  rpdLimit: z.number().int().positive().max(100_000_000).nullable().optional(),
  tpmLimit: z.number().int().positive().max(100_000_000).nullable().optional(),
  tpdLimit: z.number().int().positive().max(1_000_000_000).nullable().optional(),
  isEnabled: z.boolean().optional(),
});
export type AiCredentialUpdateInput = z.infer<typeof AiCredentialUpdateSchema>;

export const AiCredentialSummarySchema = z.object({
  id: z.string(),
  providerId: z.string(),
  label: z.string(),
  scope: CredentialScopeSchema,
  keyLast4: z.string(),
  weight: z.number().int(),
  rpmLimit: z.number().int().nullable(),
  rpdLimit: z.number().int().nullable(),
  tpmLimit: z.number().int().nullable(),
  tpdLimit: z.number().int().nullable(),
  isEnabled: z.boolean(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
});
export type AiCredentialSummary = z.infer<typeof AiCredentialSummarySchema>;

export const AiModelCreateSchema = z.object({
  providerId: z.string().trim().min(1),
  modelId: z.string().trim().min(1, "Model ID is required.").max(160),
  displayName: z.string().trim().min(1, "Display name is required.").max(120),
  contextWindow: z.number().int().min(256).max(10_000_000),
  maxOutputTokens: z.number().int().min(16).max(1_000_000),
  effectiveTpmCap: z
    .number()
    .int()
    .positive()
    .max(100_000_000)
    .nullable()
    .optional(),
  supportsTools: z.boolean().optional().default(true),
  supportsStructuredOutput: z.boolean().optional().default(false),
  logsPromptsForTraining: z.boolean().optional().default(false),
  isEnabled: z.boolean().optional().default(true),
});
export type AiModelCreateInput = z.infer<typeof AiModelCreateSchema>;

export const AiModelUpdateSchema = z.object({
  id: z.string().trim().min(1),
  modelId: z.string().trim().min(1).max(160).optional(),
  displayName: z.string().trim().min(1).max(120).optional(),
  contextWindow: z.number().int().min(256).max(10_000_000).optional(),
  maxOutputTokens: z.number().int().min(16).max(1_000_000).optional(),
  effectiveTpmCap: z
    .number()
    .int()
    .positive()
    .max(100_000_000)
    .nullable()
    .optional(),
  supportsTools: z.boolean().optional(),
  supportsStructuredOutput: z.boolean().optional(),
  logsPromptsForTraining: z.boolean().optional(),
  isEnabled: z.boolean().optional(),
});
export type AiModelUpdateInput = z.infer<typeof AiModelUpdateSchema>;

export const AiRoutingRuleCreateSchema = z.object({
  taskProfile: TaskProfileSchema,
  modelRowId: z.string().trim().min(1),
  priority: z.number().int().min(1).max(10_000).optional().default(100),
  maxEstimatedInputTokens: z
    .number()
    .int()
    .positive()
    .max(10_000_000)
    .nullable()
    .optional(),
  allowPromptLoggingModels: z.boolean().optional().default(false),
  isEnabled: z.boolean().optional().default(true),
});
export type AiRoutingRuleCreateInput = z.infer<
  typeof AiRoutingRuleCreateSchema
>;

export const AiRoutingRuleUpdateSchema = z.object({
  id: z.string().trim().min(1),
  priority: z.number().int().min(1).max(10_000).optional(),
  maxEstimatedInputTokens: z
    .number()
    .int()
    .positive()
    .max(10_000_000)
    .nullable()
    .optional(),
  allowPromptLoggingModels: z.boolean().optional(),
  isEnabled: z.boolean().optional(),
});
export type AiRoutingRuleUpdateInput = z.infer<
  typeof AiRoutingRuleUpdateSchema
>;

export const AiRoutingRuleReorderSchema = z.object({
  taskProfile: TaskProfileSchema,
  orderedRuleIds: z.array(z.string().trim().min(1)).min(1).max(100),
});
export type AiRoutingRuleReorderInput = z.infer<
  typeof AiRoutingRuleReorderSchema
>;

export const AiQuotaSettingsUpdateSchema = z.object({
  dailyStandardTurns: z.number().int().min(1).max(10_000),
  dailyResearchRuns: z.number().int().min(0).max(1_000),
  maxStepsPerTurn: z.number().int().min(1).max(30),
});
export type AiQuotaSettingsUpdateInput = z.infer<
  typeof AiQuotaSettingsUpdateSchema
>;

export const ProbeModelRequestSchema = z.object({
  modelRowId: z.string().trim().min(1),
  credentialId: z.string().trim().min(1).optional(),
});
export type ProbeModelRequest = z.infer<typeof ProbeModelRequestSchema>;

export const ProbeModelResultSchema = z.object({
  modelRowId: z.string(),
  providerSlug: z.string(),
  modelId: z.string(),
  credentialId: z.string().nullable(),
  status: ProbeStatusSchema,
  latencyMs: z.number().int().nonnegative(),
  httpOk: z.boolean(),
  structuredJsonOk: z.boolean(),
  toolCallingOk: z.boolean(),
  clientToolSchemaOk: z.boolean(),
  errorSummary: z.string().optional(),
  probedAtMs: z.number().int(),
});
export type ProbeModelResult = z.infer<typeof ProbeModelResultSchema>;

export const CircuitBreakerEntrySchema = z.object({
  credentialId: z.string(),
  modelId: z.string(),
  status: z.enum(["healthy", "cooldown"]),
  cooldownRemainingSec: z.number().int().nonnegative(),
  reason: z.string().optional(),
  expiresAtMs: z.number().int().optional(),
});
export type CircuitBreakerEntry = z.infer<typeof CircuitBreakerEntrySchema>;

export const ResetCircuitBreakerRequestSchema = z.union([
  z.object({
    resetAll: z.literal(true),
  }),
  z.object({
    resetAll: z.literal(false).optional(),
    credentialId: z.string().trim().min(1),
    modelId: z.string().trim().min(1),
  }),
]);
export type ResetCircuitBreakerRequest = z.infer<
  typeof ResetCircuitBreakerRequestSchema
>;

export const AiRuntimeTelemetryEntrySchema = z.object({
  providerSlug: z.string(),
  modelId: z.string(),
  requests: z.number().int().nonnegative(),
  failovers: z.number().int().nonnegative(),
  rateLimit429s: z.number().int().nonnegative(),
  proactiveCooldowns: z.number().int().nonnegative(),
});
export type AiRuntimeTelemetryEntry = z.infer<
  typeof AiRuntimeTelemetryEntrySchema
>;

export const CircuitBreakersSnapshotSchema = z.object({
  cooldowns: z.array(CircuitBreakerEntrySchema),
  telemetry: z.array(AiRuntimeTelemetryEntrySchema),
  backend: z.enum(["upstash", "local_redis", "memory"]),
  timestampMs: z.number().int(),
});
export type CircuitBreakersSnapshot = z.infer<
  typeof CircuitBreakersSnapshotSchema
>;

export const ResearchQueryRequestSchema = z.object({
  query: z.string().trim().min(2).max(400),
  maxResults: z.number().int().min(1).max(5).optional().default(3),
});
export type ResearchQueryRequest = z.infer<typeof ResearchQueryRequestSchema>;
