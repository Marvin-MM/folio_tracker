import { db, withDbRetry, type AppDatabase } from "@repo/db";
import {
  seedAiDefaults,
  type SeedAiDefaultsSummary,
} from "@repo/db/seed-ai-defaults";
import type {
  AiCredentialCreateInput,
  AiCredentialSummary,
  AiCredentialUpdateInput,
  AiModelCreateInput,
  AiModelUpdateInput,
  AiProviderCreateInput,
  AiProviderUpdateInput,
  AiQuotaSettingsUpdateInput,
  AiRoutingRuleCreateInput,
  AiRoutingRuleReorderInput,
  AiRoutingRuleUpdateInput,
} from "@repo/contracts";
import type {
  AiModelRecord,
  AiProviderRecord,
  AiQuotaSettingsRecord,
  AiRoutingRuleRecord,
} from "@repo/db/schema";
import {
  DrizzleAiAdminRepository,
  type AiControlPlaneDatabaseSnapshot,
} from "../dal/ai-admin-repository";
import { NotFoundError, ValidationError } from "../dal/errors";
import { encryptSecret } from "../security/secret-vault";

export class AiAdminService {
  private readonly repo: DrizzleAiAdminRepository;

  constructor(
    private readonly database: AppDatabase = db,
    repo?: DrizzleAiAdminRepository
  ) {
    this.repo = repo ?? new DrizzleAiAdminRepository(database);
  }

  async getControlPlaneSnapshot(): Promise<AiControlPlaneDatabaseSnapshot> {
    return this.repo.getSnapshot();
  }

  async seedDefaults(actorUserId: string): Promise<SeedAiDefaultsSummary> {
    const summary = await withDbRetry(() => seedAiDefaults(this.database));
    await withDbRetry(() =>
      this.repo.insertAuditLog({
        actorUserId,
        action: "ai.defaults.seeded",
        metadata: { ...summary },
      })
    );
    return summary;
  }

  async createProvider(
    actorUserId: string,
    input: AiProviderCreateInput
  ): Promise<AiProviderRecord> {
    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const existing = await this.repo.findProviderBySlug(input.slug, tx);
        if (existing) {
          throw new ValidationError(
            `An AI provider with slug "${input.slug}" already exists.`
          );
        }
        const created = await this.repo.createProvider(
          {
            slug: input.slug,
            displayName: input.displayName,
            adapterType: input.adapterType,
            baseUrl: input.baseUrl,
            isEnabled: input.isEnabled,
          },
          tx
        );
        await this.repo.insertAuditLog(
          {
            actorUserId,
            action: "ai.provider.created",
            targetId: created.id,
            metadata: {
              slug: created.slug,
              adapterType: created.adapterType,
            },
          },
          tx
        );
        return created;
      })
    );
  }

  async updateProvider(
    actorUserId: string,
    input: AiProviderUpdateInput
  ): Promise<AiProviderRecord> {
    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const updated = await this.repo.updateProvider(
          input.id,
          {
            ...(input.displayName !== undefined
              ? { displayName: input.displayName }
              : {}),
            ...(input.adapterType !== undefined
              ? { adapterType: input.adapterType }
              : {}),
            ...(input.baseUrl !== undefined ? { baseUrl: input.baseUrl } : {}),
            ...(input.isEnabled !== undefined
              ? { isEnabled: input.isEnabled }
              : {}),
          },
          tx
        );
        if (!updated) {
          throw new NotFoundError("AI provider not found.");
        }
        await this.repo.insertAuditLog(
          {
            actorUserId,
            action: "ai.provider.updated",
            targetId: updated.id,
            metadata: {
              slug: updated.slug,
              isEnabled: updated.isEnabled,
            },
          },
          tx
        );
        return updated;
      })
    );
  }

  async deleteProvider(
    actorUserId: string,
    providerId: string
  ): Promise<{ id: string; slug: string }> {
    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const deleted = await this.repo.deleteProvider(providerId, tx);
        if (!deleted) {
          throw new NotFoundError("AI provider not found.");
        }
        await this.repo.insertAuditLog(
          {
            actorUserId,
            action: "ai.provider.deleted",
            targetId: deleted.id,
            metadata: { slug: deleted.slug },
          },
          tx
        );
        return { id: deleted.id, slug: deleted.slug };
      })
    );
  }

  async createCredential(
    actorUserId: string,
    input: AiCredentialCreateInput,
    masterKey?: string
  ): Promise<AiCredentialSummary> {
    const encrypted = encryptSecret(input.apiKey, masterKey);

    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const provider = await this.repo.findProviderById(input.providerId, tx);
        if (!provider) {
          throw new NotFoundError("AI provider not found.");
        }
        const created = await this.repo.createCredential(
          {
            providerId: input.providerId,
            label: input.label,
            scope: input.scope,
            ownerUserId: null,
            encryptedApiKey: encrypted.ciphertext,
            keyIv: encrypted.iv,
            keyAuthTag: encrypted.authTag,
            keyLast4: encrypted.keyLast4,
            weight: input.weight,
            rpmLimit: input.rpmLimit ?? null,
            rpdLimit: input.rpdLimit ?? null,
            tpmLimit: input.tpmLimit ?? null,
            tpdLimit: input.tpdLimit ?? null,
            isEnabled: input.isEnabled,
          },
          tx
        );
        await this.repo.insertAuditLog(
          {
            actorUserId,
            action: "ai.credential.created",
            targetId: created.id,
            metadata: {
              providerSlug: provider.slug,
              label: created.label,
              scope: created.scope,
              keyLast4: created.keyLast4,
            },
          },
          tx
        );
        return created;
      })
    );
  }

  async updateCredential(
    actorUserId: string,
    input: AiCredentialUpdateInput,
    masterKey?: string
  ): Promise<AiCredentialSummary> {
    const encrypted = input.apiKey
      ? encryptSecret(input.apiKey, masterKey)
      : null;

    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const updated = await this.repo.updateCredential(
          input.id,
          {
            ...(input.label !== undefined ? { label: input.label } : {}),
            ...(input.scope !== undefined ? { scope: input.scope } : {}),
            ...(input.weight !== undefined ? { weight: input.weight } : {}),
            ...(input.rpmLimit !== undefined
              ? { rpmLimit: input.rpmLimit }
              : {}),
            ...(input.rpdLimit !== undefined
              ? { rpdLimit: input.rpdLimit }
              : {}),
            ...(input.tpmLimit !== undefined
              ? { tpmLimit: input.tpmLimit }
              : {}),
            ...(input.tpdLimit !== undefined
              ? { tpdLimit: input.tpdLimit }
              : {}),
            ...(input.isEnabled !== undefined
              ? { isEnabled: input.isEnabled }
              : {}),
            ...(encrypted
              ? {
                  encryptedApiKey: encrypted.ciphertext,
                  keyIv: encrypted.iv,
                  keyAuthTag: encrypted.authTag,
                  keyLast4: encrypted.keyLast4,
                }
              : {}),
          },
          tx
        );
        if (!updated) {
          throw new NotFoundError("AI credential slot not found.");
        }
        await this.repo.insertAuditLog(
          {
            actorUserId,
            action: encrypted
              ? "ai.credential.rotated"
              : "ai.credential.updated",
            targetId: updated.id,
            metadata: {
              label: updated.label,
              scope: updated.scope,
              keyLast4: updated.keyLast4,
              isEnabled: updated.isEnabled,
            },
          },
          tx
        );
        return updated;
      })
    );
  }

  async deleteCredential(
    actorUserId: string,
    credentialId: string
  ): Promise<{ id: string }> {
    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const deleted = await this.repo.deleteCredential(credentialId, tx);
        if (!deleted) {
          throw new NotFoundError("AI credential slot not found.");
        }
        await this.repo.insertAuditLog(
          {
            actorUserId,
            action: "ai.credential.deleted",
            targetId: deleted.id,
            metadata: {
              label: deleted.label,
              keyLast4: deleted.keyLast4,
            },
          },
          tx
        );
        return { id: deleted.id };
      })
    );
  }

  async createModel(
    actorUserId: string,
    input: AiModelCreateInput
  ): Promise<AiModelRecord> {
    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const provider = await this.repo.findProviderById(input.providerId, tx);
        if (!provider) {
          throw new NotFoundError("AI provider not found.");
        }
        const created = await this.repo.createModel(
          {
            providerId: input.providerId,
            modelId: input.modelId,
            displayName: input.displayName,
            contextWindow: input.contextWindow,
            maxOutputTokens: input.maxOutputTokens,
            effectiveTpmCap: input.effectiveTpmCap ?? null,
            supportsTools: input.supportsTools,
            supportsStructuredOutput: input.supportsStructuredOutput,
            logsPromptsForTraining: input.logsPromptsForTraining,
            isEnabled: input.isEnabled,
          },
          tx
        );
        await this.repo.insertAuditLog(
          {
            actorUserId,
            action: "ai.model.created",
            targetId: created.id,
            metadata: {
              providerSlug: provider.slug,
              modelId: created.modelId,
            },
          },
          tx
        );
        return created;
      })
    );
  }

  async updateModel(
    actorUserId: string,
    input: AiModelUpdateInput
  ): Promise<AiModelRecord> {
    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const updated = await this.repo.updateModel(
          input.id,
          {
            ...(input.modelId !== undefined ? { modelId: input.modelId } : {}),
            ...(input.displayName !== undefined
              ? { displayName: input.displayName }
              : {}),
            ...(input.contextWindow !== undefined
              ? { contextWindow: input.contextWindow }
              : {}),
            ...(input.maxOutputTokens !== undefined
              ? { maxOutputTokens: input.maxOutputTokens }
              : {}),
            ...(input.effectiveTpmCap !== undefined
              ? { effectiveTpmCap: input.effectiveTpmCap }
              : {}),
            ...(input.supportsTools !== undefined
              ? { supportsTools: input.supportsTools }
              : {}),
            ...(input.supportsStructuredOutput !== undefined
              ? { supportsStructuredOutput: input.supportsStructuredOutput }
              : {}),
            ...(input.logsPromptsForTraining !== undefined
              ? { logsPromptsForTraining: input.logsPromptsForTraining }
              : {}),
            ...(input.isEnabled !== undefined
              ? { isEnabled: input.isEnabled }
              : {}),
          },
          tx
        );
        if (!updated) {
          throw new NotFoundError("AI model not found.");
        }
        await this.repo.insertAuditLog(
          {
            actorUserId,
            action: "ai.model.updated",
            targetId: updated.id,
            metadata: {
              modelId: updated.modelId,
              isEnabled: updated.isEnabled,
            },
          },
          tx
        );
        return updated;
      })
    );
  }

  async deleteModel(
    actorUserId: string,
    modelId: string
  ): Promise<{ id: string }> {
    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const deleted = await this.repo.deleteModel(modelId, tx);
        if (!deleted) {
          throw new NotFoundError("AI model not found.");
        }
        await this.repo.insertAuditLog(
          {
            actorUserId,
            action: "ai.model.deleted",
            targetId: deleted.id,
            metadata: { modelId: deleted.modelId },
          },
          tx
        );
        return { id: deleted.id };
      })
    );
  }

  async createRoutingRule(
    actorUserId: string,
    input: AiRoutingRuleCreateInput
  ): Promise<AiRoutingRuleRecord> {
    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const created = await this.repo.createRoutingRule(
          {
            taskProfile: input.taskProfile,
            modelRowId: input.modelRowId,
            priority: input.priority,
            maxEstimatedInputTokens: input.maxEstimatedInputTokens ?? null,
            allowPromptLoggingModels: input.allowPromptLoggingModels,
            isEnabled: input.isEnabled,
          },
          tx
        );
        await this.repo.insertAuditLog(
          {
            actorUserId,
            action: "ai.routing_rule.created",
            targetId: created.id,
            metadata: {
              taskProfile: created.taskProfile,
              priority: created.priority,
            },
          },
          tx
        );
        return created;
      })
    );
  }

  async updateRoutingRule(
    actorUserId: string,
    input: AiRoutingRuleUpdateInput
  ): Promise<AiRoutingRuleRecord> {
    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const updated = await this.repo.updateRoutingRule(
          input.id,
          {
            ...(input.priority !== undefined
              ? { priority: input.priority }
              : {}),
            ...(input.maxEstimatedInputTokens !== undefined
              ? { maxEstimatedInputTokens: input.maxEstimatedInputTokens }
              : {}),
            ...(input.allowPromptLoggingModels !== undefined
              ? { allowPromptLoggingModels: input.allowPromptLoggingModels }
              : {}),
            ...(input.isEnabled !== undefined
              ? { isEnabled: input.isEnabled }
              : {}),
          },
          tx
        );
        if (!updated) {
          throw new NotFoundError("AI routing rule not found.");
        }
        await this.repo.insertAuditLog(
          {
            actorUserId,
            action: "ai.routing_rule.updated",
            targetId: updated.id,
            metadata: {
              taskProfile: updated.taskProfile,
              priority: updated.priority,
              isEnabled: updated.isEnabled,
            },
          },
          tx
        );
        return updated;
      })
    );
  }

  async reorderRoutingRules(
    actorUserId: string,
    input: AiRoutingRuleReorderInput
  ): Promise<AiRoutingRuleRecord[]> {
    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const existing = await this.repo.listRoutingRulesForProfile(
          input.taskProfile,
          tx
        );
        const existingSet = new Set(existing.map((r) => r.id));
        for (const id of input.orderedRuleIds) {
          if (!existingSet.has(id)) {
            throw new ValidationError(
              `Routing rule "${id}" does not belong to profile "${input.taskProfile}".`
            );
          }
        }
        for (let idx = 0; idx < input.orderedRuleIds.length; idx += 1) {
          const ruleId = input.orderedRuleIds[idx]!;
          await this.repo.updateRoutingRule(
            ruleId,
            { priority: (idx + 1) * 10 },
            tx
          );
        }
        await this.repo.insertAuditLog(
          {
            actorUserId,
            action: "ai.routing_rule.reordered",
            metadata: {
              taskProfile: input.taskProfile,
              ruleCount: input.orderedRuleIds.length,
            },
          },
          tx
        );
        return this.repo.listRoutingRulesForProfile(input.taskProfile, tx);
      })
    );
  }

  async deleteRoutingRule(
    actorUserId: string,
    ruleId: string
  ): Promise<{ id: string }> {
    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const deleted = await this.repo.deleteRoutingRule(ruleId, tx);
        if (!deleted) {
          throw new NotFoundError("AI routing rule not found.");
        }
        await this.repo.insertAuditLog(
          {
            actorUserId,
            action: "ai.routing_rule.deleted",
            targetId: deleted.id,
            metadata: { taskProfile: deleted.taskProfile },
          },
          tx
        );
        return { id: deleted.id };
      })
    );
  }

  async updateQuotaSettings(
    actorUserId: string,
    input: AiQuotaSettingsUpdateInput
  ): Promise<AiQuotaSettingsRecord> {
    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const updated = await this.repo.upsertQuotaSettings(input, tx);
        await this.repo.insertAuditLog(
          {
            actorUserId,
            action: "ai.quotas.updated",
            targetId: updated.id,
            metadata: {
              dailyStandardTurns: updated.dailyStandardTurns,
              dailyResearchRuns: updated.dailyResearchRuns,
              maxStepsPerTurn: updated.maxStepsPerTurn,
            },
          },
          tx
        );
        return updated;
      })
    );
  }
}

export const aiAdminService = new AiAdminService();
