import type {
  AiRuntimeTelemetryEntry,
  CircuitBreakerEntry,
} from "@repo/contracts";
import type { CircuitBreakerCooldownRecord } from "../../../domain/entities/routing";

export type TelemetryMetricKind =
  | "requests"
  | "failovers"
  | "rateLimit429s"
  | "proactiveCooldowns";

export interface CircuitBreakerPort {
  readonly backendKind: "upstash" | "local_redis" | "memory";

  getActiveCooldowns(): Promise<CircuitBreakerCooldownRecord[]>;

  setCooldown(params: {
    credentialId: string;
    modelId: string;
    ttlSeconds: number;
    reason: string;
  }): Promise<void>;

  recordFailure(params: {
    credentialId: string;
    modelId: string;
    providerSlug: string;
    statusCode?: number;
    retryAfterSec?: number | null;
  }): Promise<{ openedCircuit: boolean; cooldownSeconds: number }>;

  resetCooldown(credentialId: string, modelId: string): Promise<boolean>;

  resetAllCooldowns(): Promise<number>;

  recordTelemetry(
    providerSlug: string,
    modelId: string,
    metric: TelemetryMetricKind
  ): Promise<void>;

  getSnapshot(): Promise<{
    cooldowns: CircuitBreakerEntry[];
    telemetry: AiRuntimeTelemetryEntry[];
    backend: "upstash" | "local_redis" | "memory";
    timestampMs: number;
  }>;
}
