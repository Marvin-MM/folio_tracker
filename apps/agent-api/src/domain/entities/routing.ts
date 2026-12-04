import type {
  AiAdapterType,
  CredentialScope,
  ProbeStatus,
  TaskProfile,
} from "@repo/contracts";

export interface AiProviderEntity {
  readonly id: string;
  readonly slug: string;
  readonly displayName: string;
  readonly adapterType: AiAdapterType;
  readonly baseUrl: string;
  readonly isEnabled: boolean;
}

export interface AiCredentialEntity {
  readonly id: string;
  readonly providerId: string;
  readonly label: string;
  readonly scope: CredentialScope;
  readonly ownerUserId: string | null;
  readonly keyLast4: string;
  readonly weight: number;
  readonly rpmLimit: number | null;
  readonly rpdLimit: number | null;
  readonly tpmLimit: number | null;
  readonly tpdLimit: number | null;
  readonly isEnabled: boolean;
}

export interface AiModelEntity {
  readonly id: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly displayName: string;
  readonly contextWindow: number;
  readonly maxOutputTokens: number;
  readonly effectiveTpmCap: number | null;
  readonly supportsTools: boolean;
  readonly supportsStructuredOutput: boolean;
  readonly logsPromptsForTraining: boolean;
  readonly isEnabled: boolean;
  readonly lastProbedAt: number | null;
  readonly lastProbeStatus: ProbeStatus;
  readonly lastProbeLatencyMs: number | null;
}

export interface AiRoutingRuleEntity {
  readonly id: string;
  readonly taskProfile: TaskProfile;
  readonly modelRowId: string;
  readonly priority: number;
  readonly maxEstimatedInputTokens: number | null;
  readonly allowPromptLoggingModels: boolean;
  readonly isEnabled: boolean;
}

export interface AiQuotaPolicyEntity {
  readonly dailyStandardTurns: number;
  readonly dailyResearchRuns: number;
  readonly maxStepsPerTurn: number;
}

export interface AiRegistrySnapshot {
  readonly providers: readonly AiProviderEntity[];
  readonly credentials: readonly AiCredentialEntity[];
  readonly models: readonly AiModelEntity[];
  readonly routingRules: readonly AiRoutingRuleEntity[];
  readonly quotaPolicy: AiQuotaPolicyEntity;
}

export interface CandidateSelectionInput {
  readonly taskProfile: TaskProfile;
  readonly estimatedInputTokens: number;
  readonly expectedInputTokensPerMinute?: number;
  readonly requireTools: boolean;
  readonly allowPromptLogging: boolean;
  readonly userId?: string;
}

export interface RoutedCandidate {
  readonly ruleId: string;
  readonly taskProfile: TaskProfile;
  readonly priority: number;
  readonly provider: AiProviderEntity;
  readonly model: AiModelEntity;
  readonly credential: AiCredentialEntity;
}

export interface RateLimitHeaderSnapshot {
  readonly remainingRequests: number | null;
  readonly remainingTokens: number | null;
  readonly resetRequestsSec: number | null;
  readonly resetTokensSec: number | null;
  readonly resetGenericSec: number | null;
  readonly retryAfterSec: number | null;
}

export interface ProactiveCooldownDecision {
  readonly shouldCooldown: boolean;
  readonly ttlSeconds: number;
  readonly reason: string;
}

export interface CircuitBreakerCooldownRecord {
  readonly credentialId: string;
  readonly modelId: string;
  readonly reason: string;
  readonly expiresAtMs: number;
}

export type QuotaBucket = "standard_turn" | "research_run";

export interface QuotaConsumptionResult {
  readonly allowed: boolean;
  readonly bucket: QuotaBucket;
  readonly used: number;
  readonly limit: number;
  readonly remaining: number;
  readonly resetAtMs: number;
}
