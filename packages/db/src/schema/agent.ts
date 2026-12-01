import { sql } from "drizzle-orm";
import {
  check,
  customType,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { ulid } from "ulidx";
import { users } from "./auth";

export const AI_ADAPTER_TYPES = [
  "openai_compatible",
  "groq",
  "google",
] as const;
export type AiAdapterType = (typeof AI_ADAPTER_TYPES)[number];

export const AI_CREDENTIAL_SCOPES = [
  "platform_free",
  "platform_paid",
  "user_byok",
] as const;
export type AiCredentialScope = (typeof AI_CREDENTIAL_SCOPES)[number];

export const AI_PROBE_STATUSES = [
  "untested",
  "healthy",
  "no_tools",
  "failed",
] as const;
export type AiProbeStatus = (typeof AI_PROBE_STATUSES)[number];

export const AI_TASK_PROFILES = [
  "fast_router",
  "reasoning_planner",
  "research_synthesizer",
  "prompt_guard",
] as const;
export type AiTaskProfile = (typeof AI_TASK_PROFILES)[number];

export const AGENT_MESSAGE_ROLES = [
  "user",
  "assistant",
  "system",
  "tool",
] as const;
export type AgentMessageRole = (typeof AGENT_MESSAGE_ROLES)[number];

export const AGENT_MESSAGE_STATUSES = [
  "streaming",
  "completed",
  "aborted",
  "failed",
] as const;
export type AgentMessageStatus = (typeof AGENT_MESSAGE_STATUSES)[number];

export const AGENT_PROPOSAL_STATUSES = [
  "pending",
  "executed",
  "rejected",
  "expired",
  "undone",
] as const;
export type AgentProposalStatus = (typeof AGENT_PROPOSAL_STATUSES)[number];

export const WORKSPACE_EMBEDDING_ENTITY_TYPES = [
  "note",
  "operation",
  "task",
] as const;
export type WorkspaceEmbeddingEntityType =
  (typeof WORKSPACE_EMBEDDING_ENTITY_TYPES)[number];

export const DEFAULT_AGENT_PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000;

export const float32Vector = customType<{
  data: number[];
  driverData: Uint8Array | Buffer | string;
  config: { dimensions: number };
}>({
  dataType(config) {
    return `F32_BLOB(${config?.dimensions ?? 384})`;
  },
  toDriver(value: number[]): string {
    return JSON.stringify(value);
  },
  fromDriver(value: Uint8Array | Buffer | string): number[] {
    if (typeof value === "string") {
      return JSON.parse(value) as number[];
    }
    const view = new DataView(
      value.buffer,
      value.byteOffset,
      value.byteLength
    );
    const out: number[] = [];
    for (let offset = 0; offset + 4 <= view.byteLength; offset += 4) {
      out.push(view.getFloat32(offset, true));
    }
    return out;
  },
});

export const aiProviders = sqliteTable(
  "ai_providers",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => ulid()),
    slug: text("slug").notNull().unique(),
    displayName: text("display_name").notNull(),
    adapterType: text("adapter_type", { enum: AI_ADAPTER_TYPES }).notNull(),
    baseUrl: text("base_url").notNull(),
    isEnabled: integer("is_enabled", { mode: "boolean" })
      .notNull()
      .default(true),
    createdAt: integer("created_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now()),
    updatedAt: integer("updated_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now()),
  },
  (table) => [
    index("ai_providers_enabled_idx").on(table.isEnabled),
    check(
      "ai_providers_adapter_type_check",
      sql`${table.adapterType} IN ('openai_compatible', 'groq', 'google')`
    ),
  ]
);

export const aiProviderCredentials = sqliteTable(
  "ai_provider_credentials",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => ulid()),
    providerId: text("provider_id")
      .notNull()
      .references(() => aiProviders.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    scope: text("scope", { enum: AI_CREDENTIAL_SCOPES }).notNull(),
    ownerUserId: text("owner_user_id").references(() => users.id, {
      onDelete: "cascade",
    }),
    encryptedApiKey: text("encrypted_api_key").notNull(),
    keyIv: text("key_iv").notNull(),
    keyAuthTag: text("key_auth_tag").notNull(),
    keyLast4: text("key_last4").notNull(),
    weight: integer("weight", { mode: "number" }).notNull().default(100),
    rpmLimit: integer("rpm_limit", { mode: "number" }),
    rpdLimit: integer("rpd_limit", { mode: "number" }),
    tpmLimit: integer("tpm_limit", { mode: "number" }),
    tpdLimit: integer("tpd_limit", { mode: "number" }),
    isEnabled: integer("is_enabled", { mode: "boolean" })
      .notNull()
      .default(true),
    createdAt: integer("created_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now()),
    updatedAt: integer("updated_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now()),
  },
  (table) => [
    index("ai_provider_credentials_provider_enabled_scope_idx").on(
      table.providerId,
      table.isEnabled,
      table.scope
    ),
    index("ai_provider_credentials_owner_user_idx").on(table.ownerUserId),
    check(
      "ai_provider_credentials_scope_check",
      sql`${table.scope} IN ('platform_free', 'platform_paid', 'user_byok')`
    ),
    check(
      "ai_provider_credentials_byok_owner_check",
      sql`(${table.scope} = 'user_byok' AND ${table.ownerUserId} IS NOT NULL) OR (${table.scope} != 'user_byok' AND ${table.ownerUserId} IS NULL)`
    ),
    check(
      "ai_provider_credentials_weight_positive_check",
      sql`${table.weight} > 0`
    ),
  ]
);

export const aiModels = sqliteTable(
  "ai_models",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => ulid()),
    providerId: text("provider_id")
      .notNull()
      .references(() => aiProviders.id, { onDelete: "cascade" }),
    modelId: text("model_id").notNull(),
    displayName: text("display_name").notNull(),
    contextWindow: integer("context_window", { mode: "number" }).notNull(),
    maxOutputTokens: integer("max_output_tokens", { mode: "number" }).notNull(),
    effectiveTpmCap: integer("effective_tpm_cap", { mode: "number" }),
    supportsTools: integer("supports_tools", { mode: "boolean" })
      .notNull()
      .default(true),
    supportsStructuredOutput: integer("supports_structured_output", {
      mode: "boolean",
    })
      .notNull()
      .default(false),
    logsPromptsForTraining: integer("logs_prompts_for_training", {
      mode: "boolean",
    })
      .notNull()
      .default(false),
    isEnabled: integer("is_enabled", { mode: "boolean" })
      .notNull()
      .default(true),
    lastProbedAt: integer("last_probed_at", { mode: "number" }),
    lastProbeStatus: text("last_probe_status", { enum: AI_PROBE_STATUSES })
      .notNull()
      .default("untested"),
    lastProbeLatencyMs: integer("last_probe_latency_ms", { mode: "number" }),
    createdAt: integer("created_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now()),
    updatedAt: integer("updated_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now()),
  },
  (table) => [
    uniqueIndex("ai_models_provider_model_uidx").on(
      table.providerId,
      table.modelId
    ),
    index("ai_models_enabled_idx").on(table.isEnabled),
    check(
      "ai_models_probe_status_check",
      sql`${table.lastProbeStatus} IN ('untested', 'healthy', 'no_tools', 'failed')`
    ),
  ]
);

export const aiRoutingRules = sqliteTable(
  "ai_routing_rules",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => ulid()),
    taskProfile: text("task_profile", { enum: AI_TASK_PROFILES }).notNull(),
    modelRowId: text("model_row_id")
      .notNull()
      .references(() => aiModels.id, { onDelete: "cascade" }),
    priority: integer("priority", { mode: "number" }).notNull().default(100),
    maxEstimatedInputTokens: integer("max_estimated_input_tokens", {
      mode: "number",
    }),
    allowPromptLoggingModels: integer("allow_prompt_logging_models", {
      mode: "boolean",
    })
      .notNull()
      .default(false),
    isEnabled: integer("is_enabled", { mode: "boolean" })
      .notNull()
      .default(true),
  },
  (table) => [
    index("ai_routing_rules_profile_enabled_priority_idx").on(
      table.taskProfile,
      table.isEnabled,
      table.priority
    ),
    index("ai_routing_rules_model_row_idx").on(table.modelRowId),
    check(
      "ai_routing_rules_task_profile_check",
      sql`${table.taskProfile} IN ('fast_router', 'reasoning_planner', 'research_synthesizer', 'prompt_guard')`
    ),
  ]
);

export const aiQuotaSettings = sqliteTable(
  "ai_quota_settings",
  {
    id: text("id").primaryKey().default("default"),
    dailyStandardTurns: integer("daily_standard_turns", { mode: "number" })
      .notNull()
      .default(40),
    dailyResearchRuns: integer("daily_research_runs", { mode: "number" })
      .notNull()
      .default(5),
    maxStepsPerTurn: integer("max_steps_per_turn", { mode: "number" })
      .notNull()
      .default(6),
    updatedAt: integer("updated_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now()),
  },
  (table) => [
    check(
      "ai_quota_settings_standard_turns_check",
      sql`${table.dailyStandardTurns} > 0`
    ),
    check(
      "ai_quota_settings_research_runs_check",
      sql`${table.dailyResearchRuns} >= 0`
    ),
    check(
      "ai_quota_settings_max_steps_check",
      sql`${table.maxStepsPerTurn} > 0`
    ),
  ]
);

export const agentThreads = sqliteTable(
  "agent_threads",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => ulid()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    rollingSummary: text("rolling_summary"),
    compactedUpToMessageId: text("compacted_up_to_message_id"),
    lastRoute: text("last_route"),
    createdAt: integer("created_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now()),
    updatedAt: integer("updated_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now()),
  },
  (table) => [
    index("agent_threads_user_updated_idx").on(table.userId, table.updatedAt),
  ]
);

export const agentMessages = sqliteTable(
  "agent_messages",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => ulid()),
    threadId: text("thread_id")
      .notNull()
      .references(() => agentThreads.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role", { enum: AGENT_MESSAGE_ROLES }).notNull(),
    partsJson: text("parts_json").notNull(),
    modelUsed: text("model_used"),
    providerUsed: text("provider_used"),
    inputTokens: integer("input_tokens", { mode: "number" }),
    outputTokens: integer("output_tokens", { mode: "number" }),
    status: text("status", { enum: AGENT_MESSAGE_STATUSES })
      .notNull()
      .default("completed"),
    createdAt: integer("created_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now()),
  },
  (table) => [
    index("agent_messages_thread_created_idx").on(
      table.threadId,
      table.createdAt
    ),
    index("agent_messages_user_created_idx").on(table.userId, table.createdAt),
    check(
      "agent_messages_role_check",
      sql`${table.role} IN ('user', 'assistant', 'system', 'tool')`
    ),
    check(
      "agent_messages_status_check",
      sql`${table.status} IN ('streaming', 'completed', 'aborted', 'failed')`
    ),
  ]
);

export const agentProposals = sqliteTable(
  "agent_proposals",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => ulid()),
    threadId: text("thread_id")
      .notNull()
      .references(() => agentThreads.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    proposalType: text("proposal_type").notNull(),
    summary: text("summary").notNull(),
    payloadJson: text("payload_json").notNull(),
    status: text("status", { enum: AGENT_PROPOSAL_STATUSES })
      .notNull()
      .default("pending"),
    expiresAt: integer("expires_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now() + DEFAULT_AGENT_PROPOSAL_TTL_MS),
    executedAt: integer("executed_at", { mode: "number" }),
    createdAt: integer("created_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now()),
  },
  (table) => [
    index("agent_proposals_user_status_expires_idx").on(
      table.userId,
      table.status,
      table.expiresAt
    ),
    index("agent_proposals_thread_created_idx").on(
      table.threadId,
      table.createdAt
    ),
    check(
      "agent_proposals_status_check",
      sql`${table.status} IN ('pending', 'executed', 'rejected', 'expired', 'undone')`
    ),
  ]
);

export const agentActionLogs = sqliteTable(
  "agent_action_logs",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => ulid()),
    proposalId: text("proposal_id")
      .notNull()
      .references(() => agentProposals.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    actionType: text("action_type").notNull(),
    beforeSnapshotJson: text("before_snapshot_json"),
    afterSnapshotJson: text("after_snapshot_json"),
    undoneAt: integer("undone_at", { mode: "number" }),
    createdAt: integer("created_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now()),
  },
  (table) => [
    index("agent_action_logs_proposal_idx").on(table.proposalId),
    index("agent_action_logs_user_created_idx").on(
      table.userId,
      table.createdAt
    ),
  ]
);

export const workspaceEmbeddings = sqliteTable(
  "workspace_embeddings",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => ulid()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    entityType: text("entity_type", {
      enum: WORKSPACE_EMBEDDING_ENTITY_TYPES,
    }).notNull(),
    entityId: text("entity_id").notNull(),
    contentHash: text("content_hash").notNull(),
    embeddingModel: text("embedding_model")
      .notNull()
      .default("bge-small-en-v1.5"),
    embedding: float32Vector("embedding", { dimensions: 384 }).notNull(),
    snippet: text("snippet").notNull(),
    updatedAt: integer("updated_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now()),
  },
  (table) => [
    uniqueIndex("workspace_embeddings_entity_uidx").on(
      table.entityType,
      table.entityId
    ),
    index("workspace_embeddings_user_entity_type_idx").on(
      table.userId,
      table.entityType
    ),
    index("workspace_embeddings_user_model_idx").on(
      table.userId,
      table.embeddingModel
    ),
    check(
      "workspace_embeddings_entity_type_check",
      sql`${table.entityType} IN ('note', 'operation', 'task')`
    ),
    check(
      "workspace_embeddings_snippet_length_check",
      sql`length(${table.snippet}) <= 400`
    ),
  ]
);

export type AiProviderRecord = typeof aiProviders.$inferSelect;
export type NewAiProviderRecord = typeof aiProviders.$inferInsert;
export type AiProviderCredentialRecord =
  typeof aiProviderCredentials.$inferSelect;
export type NewAiProviderCredentialRecord =
  typeof aiProviderCredentials.$inferInsert;
export type AiModelRecord = typeof aiModels.$inferSelect;
export type NewAiModelRecord = typeof aiModels.$inferInsert;
export type AiRoutingRuleRecord = typeof aiRoutingRules.$inferSelect;
export type NewAiRoutingRuleRecord = typeof aiRoutingRules.$inferInsert;
export type AiQuotaSettingsRecord = typeof aiQuotaSettings.$inferSelect;
export type AgentThreadRecord = typeof agentThreads.$inferSelect;
export type AgentMessageRecord = typeof agentMessages.$inferSelect;
export type AgentProposalRecord = typeof agentProposals.$inferSelect;
export type AgentActionLogRecord = typeof agentActionLogs.$inferSelect;
export type WorkspaceEmbeddingRecord = typeof workspaceEmbeddings.$inferSelect;
