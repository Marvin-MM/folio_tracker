import type {
  AiCredentialSummary,
  CircuitBreakersSnapshot,
  ProbeModelResult,
} from "@repo/contracts";
import type { DurableModelUsageSummary } from "@repo/core/dal/ai-admin-repository";
import type {
  AiModelRecord,
  AiProviderRecord,
  AiQuotaSettingsRecord,
  AiRoutingRuleRecord,
} from "@repo/db/schema";

export interface LiveRuntimeCircuitBreakerState {
  readonly reachable: boolean;
  readonly snapshot: CircuitBreakersSnapshot | null;
  readonly error?: string;
}

export interface AdminAiControlPlanePayload {
  readonly providers: AiProviderRecord[];
  readonly credentials: AiCredentialSummary[];
  readonly models: AiModelRecord[];
  readonly routingRules: AiRoutingRuleRecord[];
  readonly quotaSettings: AiQuotaSettingsRecord;
  readonly usageTelemetry: DurableModelUsageSummary[];
  readonly runtime: LiveRuntimeCircuitBreakerState;
  readonly fetchedAtMs: number;
}

export type LatestProbeMap = Record<string, ProbeModelResult>;
