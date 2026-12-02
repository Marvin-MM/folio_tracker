import { asc, count, eq, isNotNull, sql } from "drizzle-orm";
import { db, type AppDatabase, type DbExecutor } from "@repo/db";
import {
  adminAuditLogs,
  agentMessages,
  aiModels,
  aiProviderCredentials,
  aiProviders,
  aiQuotaSettings,
  aiRoutingRules,
  type AiModelRecord,
  type AiProviderRecord,
  type AiQuotaSettingsRecord,
  type AiRoutingRuleRecord,
  type AiTaskProfile,
} from "@repo/db/schema";
import type { AiCredentialSummary } from "@repo/contracts";

export interface DurableModelUsageSummary {
  readonly providerSlug: string;
  readonly modelId: string;
  readonly totalTurns: number;
  readonly completedTurns: number;
  readonly failedTurns: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface AiControlPlaneDatabaseSnapshot {
  readonly providers: AiProviderRecord[];
  readonly credentials: AiCredentialSummary[];
  readonly models: AiModelRecord[];
  readonly routingRules: AiRoutingRuleRecord[];
  readonly quotaSettings: AiQuotaSettingsRecord;
  readonly usageTelemetry: DurableModelUsageSummary[];
}

export class DrizzleAiAdminRepository {
  constructor(private readonly database: AppDatabase = db) {}

  async getSnapshot(
    executor: DbExecutor = this.database
  ): Promise<AiControlPlaneDatabaseSnapshot> {
    const [providers, credentials, models, routingRules, quotaRows, usageRows] =
      await Promise.all([
        executor.select().from(aiProviders).orderBy(asc(aiProviders.slug)),
        executor
          .select({
            id: aiProviderCredentials.id,
            providerId: aiProviderCredentials.providerId,
            label: aiProviderCredentials.label,
            scope: aiProviderCredentials.scope,
            keyLast4: aiProviderCredentials.keyLast4,
            weight: aiProviderCredentials.weight,
            rpmLimit: aiProviderCredentials.rpmLimit,
            rpdLimit: aiProviderCredentials.rpdLimit,
            tpmLimit: aiProviderCredentials.tpmLimit,
            tpdLimit: aiProviderCredentials.tpdLimit,
            isEnabled: aiProviderCredentials.isEnabled,
            createdAt: aiProviderCredentials.createdAt,
            updatedAt: aiProviderCredentials.updatedAt,
          })
          .from(aiProviderCredentials)
          .orderBy(
            asc(aiProviderCredentials.scope),
            asc(aiProviderCredentials.createdAt)
          ),
        executor
          .select()
          .from(aiModels)
          .orderBy(asc(aiModels.providerId), asc(aiModels.modelId)),
        executor
          .select()
          .from(aiRoutingRules)
          .orderBy(
            asc(aiRoutingRules.taskProfile),
            asc(aiRoutingRules.priority),
            asc(aiRoutingRules.id)
          ),
        executor
          .select()
          .from(aiQuotaSettings)
          .where(eq(aiQuotaSettings.id, "default"))
          .limit(1),
        executor
          .select({
            providerSlug: agentMessages.providerUsed,
            modelId: agentMessages.modelUsed,
            totalTurns: count(agentMessages.id),
            completedTurns: sql<number>`coalesce(sum(case when ${agentMessages.status} = 'completed' then 1 else 0 end), 0)`,
            failedTurns: sql<number>`coalesce(sum(case when ${agentMessages.status} = 'failed' then 1 else 0 end), 0)`,
            inputTokens: sql<number>`coalesce(sum(${agentMessages.inputTokens}), 0)`,
            outputTokens: sql<number>`coalesce(sum(${agentMessages.outputTokens}), 0)`,
          })
          .from(agentMessages)
          .where(isNotNull(agentMessages.modelUsed))
          .groupBy(agentMessages.providerUsed, agentMessages.modelUsed),
      ]);

    const quotaSettings: AiQuotaSettingsRecord = quotaRows[0] ?? {
      id: "default",
      dailyStandardTurns: 40,
      dailyResearchRuns: 5,
      maxStepsPerTurn: 6,
      updatedAt: Date.now(),
    };

    const usageTelemetry: DurableModelUsageSummary[] = usageRows
      .filter((row) => row.modelId !== null)
      .map((row) => ({
        providerSlug: row.providerSlug ?? "unknown",
        modelId: row.modelId ?? "unknown",
        totalTurns: Number(row.totalTurns ?? 0),
        completedTurns: Number(row.completedTurns ?? 0),
        failedTurns: Number(row.failedTurns ?? 0),
        inputTokens: Number(row.inputTokens ?? 0),
        outputTokens: Number(row.outputTokens ?? 0),
      }));

    return {
      providers,
      credentials,
      models,
      routingRules,
      quotaSettings,
      usageTelemetry,
    };
  }

  async findProviderById(id: string, executor: DbExecutor = this.database) {
    const [row] = await executor
      .select()
      .from(aiProviders)
      .where(eq(aiProviders.id, id))
      .limit(1);
    return row ?? null;
  }

  async findProviderBySlug(slug: string, executor: DbExecutor = this.database) {
    const [row] = await executor
      .select()
      .from(aiProviders)
      .where(eq(aiProviders.slug, slug))
      .limit(1);
    return row ?? null;
  }

  async createProvider(
    values: typeof aiProviders.$inferInsert,
    executor: DbExecutor = this.database
  ): Promise<AiProviderRecord> {
    const [created] = await executor
      .insert(aiProviders)
      .values(values)
      .returning();
    if (!created) throw new Error("Failed to insert AI provider.");
    return created;
  }

  async updateProvider(
    id: string,
    values: Partial<typeof aiProviders.$inferInsert>,
    executor: DbExecutor = this.database
  ): Promise<AiProviderRecord | null> {
    const [updated] = await executor
      .update(aiProviders)
      .set({ ...values, updatedAt: Date.now() })
      .where(eq(aiProviders.id, id))
      .returning();
    return updated ?? null;
  }

  async deleteProvider(
    id: string,
    executor: DbExecutor = this.database
  ): Promise<AiProviderRecord | null> {
    const [deleted] = await executor
      .delete(aiProviders)
      .where(eq(aiProviders.id, id))
      .returning();
    return deleted ?? null;
  }

  async createCredential(
    values: typeof aiProviderCredentials.$inferInsert,
    executor: DbExecutor = this.database
  ): Promise<AiCredentialSummary> {
    const [created] = await executor
      .insert(aiProviderCredentials)
      .values(values)
      .returning({
        id: aiProviderCredentials.id,
        providerId: aiProviderCredentials.providerId,
        label: aiProviderCredentials.label,
        scope: aiProviderCredentials.scope,
        keyLast4: aiProviderCredentials.keyLast4,
        weight: aiProviderCredentials.weight,
        rpmLimit: aiProviderCredentials.rpmLimit,
        rpdLimit: aiProviderCredentials.rpdLimit,
        tpmLimit: aiProviderCredentials.tpmLimit,
        tpdLimit: aiProviderCredentials.tpdLimit,
        isEnabled: aiProviderCredentials.isEnabled,
        createdAt: aiProviderCredentials.createdAt,
        updatedAt: aiProviderCredentials.updatedAt,
      });
    if (!created) throw new Error("Failed to insert AI credential.");
    return created;
  }

  async updateCredential(
    id: string,
    values: Partial<typeof aiProviderCredentials.$inferInsert>,
    executor: DbExecutor = this.database
  ): Promise<AiCredentialSummary | null> {
    const [updated] = await executor
      .update(aiProviderCredentials)
      .set({ ...values, updatedAt: Date.now() })
      .where(eq(aiProviderCredentials.id, id))
      .returning({
        id: aiProviderCredentials.id,
        providerId: aiProviderCredentials.providerId,
        label: aiProviderCredentials.label,
        scope: aiProviderCredentials.scope,
        keyLast4: aiProviderCredentials.keyLast4,
        weight: aiProviderCredentials.weight,
        rpmLimit: aiProviderCredentials.rpmLimit,
        rpdLimit: aiProviderCredentials.rpdLimit,
        tpmLimit: aiProviderCredentials.tpmLimit,
        tpdLimit: aiProviderCredentials.tpdLimit,
        isEnabled: aiProviderCredentials.isEnabled,
        createdAt: aiProviderCredentials.createdAt,
        updatedAt: aiProviderCredentials.updatedAt,
      });
    return updated ?? null;
  }

  async deleteCredential(
    id: string,
    executor: DbExecutor = this.database
  ): Promise<AiCredentialSummary | null> {
    const [deleted] = await executor
      .delete(aiProviderCredentials)
      .where(eq(aiProviderCredentials.id, id))
      .returning({
        id: aiProviderCredentials.id,
        providerId: aiProviderCredentials.providerId,
        label: aiProviderCredentials.label,
        scope: aiProviderCredentials.scope,
        keyLast4: aiProviderCredentials.keyLast4,
        weight: aiProviderCredentials.weight,
        rpmLimit: aiProviderCredentials.rpmLimit,
        rpdLimit: aiProviderCredentials.rpdLimit,
        tpmLimit: aiProviderCredentials.tpmLimit,
        tpdLimit: aiProviderCredentials.tpdLimit,
        isEnabled: aiProviderCredentials.isEnabled,
        createdAt: aiProviderCredentials.createdAt,
        updatedAt: aiProviderCredentials.updatedAt,
      });
    return deleted ?? null;
  }

  async createModel(
    values: typeof aiModels.$inferInsert,
    executor: DbExecutor = this.database
  ): Promise<AiModelRecord> {
    const [created] = await executor.insert(aiModels).values(values).returning();
    if (!created) throw new Error("Failed to insert AI model.");
    return created;
  }

  async updateModel(
    id: string,
    values: Partial<typeof aiModels.$inferInsert>,
    executor: DbExecutor = this.database
  ): Promise<AiModelRecord | null> {
    const [updated] = await executor
      .update(aiModels)
      .set({ ...values, updatedAt: Date.now() })
      .where(eq(aiModels.id, id))
      .returning();
    return updated ?? null;
  }

  async deleteModel(
    id: string,
    executor: DbExecutor = this.database
  ): Promise<AiModelRecord | null> {
    const [deleted] = await executor
      .delete(aiModels)
      .where(eq(aiModels.id, id))
      .returning();
    return deleted ?? null;
  }

  async createRoutingRule(
    values: typeof aiRoutingRules.$inferInsert,
    executor: DbExecutor = this.database
  ): Promise<AiRoutingRuleRecord> {
    const [created] = await executor
      .insert(aiRoutingRules)
      .values(values)
      .returning();
    if (!created) throw new Error("Failed to insert AI routing rule.");
    return created;
  }

  async updateRoutingRule(
    id: string,
    values: Partial<typeof aiRoutingRules.$inferInsert>,
    executor: DbExecutor = this.database
  ): Promise<AiRoutingRuleRecord | null> {
    const [updated] = await executor
      .update(aiRoutingRules)
      .set(values)
      .where(eq(aiRoutingRules.id, id))
      .returning();
    return updated ?? null;
  }

  async deleteRoutingRule(
    id: string,
    executor: DbExecutor = this.database
  ): Promise<AiRoutingRuleRecord | null> {
    const [deleted] = await executor
      .delete(aiRoutingRules)
      .where(eq(aiRoutingRules.id, id))
      .returning();
    return deleted ?? null;
  }

  async listRoutingRulesForProfile(
    taskProfile: AiTaskProfile,
    executor: DbExecutor = this.database
  ): Promise<AiRoutingRuleRecord[]> {
    return executor
      .select()
      .from(aiRoutingRules)
      .where(eq(aiRoutingRules.taskProfile, taskProfile))
      .orderBy(asc(aiRoutingRules.priority), asc(aiRoutingRules.id));
  }

  async upsertQuotaSettings(
    values: {
      dailyStandardTurns: number;
      dailyResearchRuns: number;
      maxStepsPerTurn: number;
    },
    executor: DbExecutor = this.database
  ): Promise<AiQuotaSettingsRecord> {
    const now = Date.now();
    const [row] = await executor
      .insert(aiQuotaSettings)
      .values({
        id: "default",
        dailyStandardTurns: values.dailyStandardTurns,
        dailyResearchRuns: values.dailyResearchRuns,
        maxStepsPerTurn: values.maxStepsPerTurn,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: aiQuotaSettings.id,
        set: {
          dailyStandardTurns: values.dailyStandardTurns,
          dailyResearchRuns: values.dailyResearchRuns,
          maxStepsPerTurn: values.maxStepsPerTurn,
          updatedAt: now,
        },
      })
      .returning();
    if (!row) throw new Error("Failed to save AI quota settings.");
    return row;
  }

  async insertAuditLog(
    entry: {
      actorUserId: string;
      action: string;
      targetId?: string | null;
      metadata?: Record<string, unknown>;
    },
    executor: DbExecutor = this.database
  ): Promise<void> {
    await executor.insert(adminAuditLogs).values({
      actorUserId: entry.actorUserId,
      action: entry.action,
      targetType: "system",
      targetId: entry.targetId ?? null,
      metadataJson: JSON.stringify(entry.metadata ?? {}),
      createdAt: Date.now(),
    });
  }
}

export const aiAdminRepository = new DrizzleAiAdminRepository();
