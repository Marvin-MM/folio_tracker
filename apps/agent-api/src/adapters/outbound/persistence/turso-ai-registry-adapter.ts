import { and, asc, eq } from "drizzle-orm";
import { db, withDbRetry, type AppDatabase } from "@repo/db";
import {
  aiModels,
  aiProviderCredentials,
  aiProviders,
  aiQuotaSettings,
  aiRoutingRules,
} from "@repo/db/schema";
import type { ProbeStatus } from "@repo/contracts";
import { decryptSecret } from "@repo/core/security/secret-vault";
import type {
  AiRegistryPort,
  ModelLookupTarget,
} from "../../../application/ports/outbound/ai-registry-port";
import type { AiRegistrySnapshot } from "../../../domain/entities/routing";
import { AgentValidationError } from "../../../domain/errors/agent-errors";

const DEFAULT_CACHE_TTL_MS = 30_000;

export interface TursoAiRegistryConfig {
  readonly database?: AppDatabase;
  readonly cacheTtlMs?: number;
  readonly masterKey?: string;
}

export class TursoAiRegistryAdapter implements AiRegistryPort {
  private readonly database: AppDatabase;
  private readonly cacheTtlMs: number;
  private readonly masterKey: string | undefined;

  private snapshotVersion = 0;
  private cachedSnapshot: {
    data: AiRegistrySnapshot;
    expiresAtMs: number;
  } | null = null;

  constructor(config: TursoAiRegistryConfig = {}) {
    this.database = config.database ?? db;
    this.cacheTtlMs = config.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.masterKey = config.masterKey;
  }

  async getSnapshot(): Promise<AiRegistrySnapshot> {
    const now = Date.now();
    if (this.cachedSnapshot && this.cachedSnapshot.expiresAtMs > now) {
      return this.cachedSnapshot.data;
    }

    const snapshotVersion = this.snapshotVersion;
    const [providers, credentials, models, routingRules, quotaRows] =
      await Promise.all([
        this.database.select().from(aiProviders).orderBy(asc(aiProviders.slug)),
        this.database
          .select({
            id: aiProviderCredentials.id,
            providerId: aiProviderCredentials.providerId,
            label: aiProviderCredentials.label,
            scope: aiProviderCredentials.scope,
            ownerUserId: aiProviderCredentials.ownerUserId,
            keyLast4: aiProviderCredentials.keyLast4,
            weight: aiProviderCredentials.weight,
            rpmLimit: aiProviderCredentials.rpmLimit,
            rpdLimit: aiProviderCredentials.rpdLimit,
            tpmLimit: aiProviderCredentials.tpmLimit,
            tpdLimit: aiProviderCredentials.tpdLimit,
            isEnabled: aiProviderCredentials.isEnabled,
          })
          .from(aiProviderCredentials),
        this.database.select().from(aiModels),
        this.database
          .select()
          .from(aiRoutingRules)
          .orderBy(asc(aiRoutingRules.priority), asc(aiRoutingRules.id)),
        this.database
          .select()
          .from(aiQuotaSettings)
          .where(eq(aiQuotaSettings.id, "default"))
          .limit(1),
      ]);

    const quotaRow = quotaRows[0];
    const snapshot: AiRegistrySnapshot = {
      providers: providers.map((p) => ({
        id: p.id,
        slug: p.slug,
        displayName: p.displayName,
        adapterType: p.adapterType,
        baseUrl: p.baseUrl,
        isEnabled: p.isEnabled,
      })),
      credentials,
      models: models.map((m) => ({
        id: m.id,
        providerId: m.providerId,
        modelId: m.modelId,
        displayName: m.displayName,
        contextWindow: m.contextWindow,
        maxOutputTokens: m.maxOutputTokens,
        effectiveTpmCap: m.effectiveTpmCap,
        supportsTools: m.supportsTools,
        supportsStructuredOutput: m.supportsStructuredOutput,
        logsPromptsForTraining: m.logsPromptsForTraining,
        isEnabled: m.isEnabled,
        lastProbedAt: m.lastProbedAt,
        lastProbeStatus: m.lastProbeStatus,
        lastProbeLatencyMs: m.lastProbeLatencyMs,
      })),
      routingRules,
      quotaPolicy: {
        dailyStandardTurns: quotaRow?.dailyStandardTurns ?? 40,
        dailyResearchRuns: quotaRow?.dailyResearchRuns ?? 5,
        maxStepsPerTurn: quotaRow?.maxStepsPerTurn ?? 6,
      },
    };

    if (snapshotVersion === this.snapshotVersion) {
      this.cachedSnapshot = { data: snapshot, expiresAtMs: now + this.cacheTtlMs };
    }

    return snapshot;
  }

  async getModelTarget(
    modelRowId: string,
    credentialId?: string
  ): Promise<ModelLookupTarget | null> {
    const snapshot = await this.getSnapshot();
    const model = snapshot.models.find((m) => m.id === modelRowId);
    if (!model) return null;

    const provider = snapshot.providers.find((p) => p.id === model.providerId);
    if (!provider) return null;

    const providerCreds = snapshot.credentials.filter(
      (c) =>
        c.providerId === provider.id &&
        c.isEnabled &&
        c.scope !== "user_byok" &&
        (!credentialId || c.id === credentialId)
    );

    return {
      provider,
      model,
      credentials: providerCreds,
    };
  }

  async decryptCredentialKey(credentialId: string): Promise<string> {
    const [row] = await this.database
      .select({
        id: aiProviderCredentials.id,
        encryptedApiKey: aiProviderCredentials.encryptedApiKey,
        keyIv: aiProviderCredentials.keyIv,
        keyAuthTag: aiProviderCredentials.keyAuthTag,
      })
      .from(aiProviderCredentials)
      .innerJoin(aiProviders, eq(aiProviders.id, aiProviderCredentials.providerId))
      .where(and(
        eq(aiProviderCredentials.id, credentialId),
        eq(aiProviderCredentials.isEnabled, true),
        eq(aiProviders.isEnabled, true),
      ))
      .limit(1);

    if (!row) {
      throw new AgentValidationError(
        `Credential slot "${credentialId}" was not found.`
      );
    }

    return decryptSecret(
      row.encryptedApiKey,
      row.keyIv,
      row.keyAuthTag,
      this.masterKey
    );
  }

  async recordModelProbeResult(params: {
    modelRowId: string;
    status: ProbeStatus;
    latencyMs: number;
    probedAtMs: number;
  }): Promise<void> {
    await withDbRetry(() =>
      this.database
        .update(aiModels)
        .set({
          lastProbedAt: params.probedAtMs,
          lastProbeStatus: params.status,
          lastProbeLatencyMs: params.latencyMs,
          updatedAt: params.probedAtMs,
        })
        .where(eq(aiModels.id, params.modelRowId))
    );
    this.bustCache();
  }

  bustCache(): void {
    this.snapshotVersion++;
    this.cachedSnapshot = null;
  }
}
