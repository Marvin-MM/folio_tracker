import type { EmbeddingRuntimeStatus } from "../../../domain/entities/vector-document";

export interface HealthReport {
  readonly status: "healthy" | "degraded";
  readonly turso: {
    readonly ok: boolean;
    readonly latencyMs: number;
  };
  readonly embeddings: EmbeddingRuntimeStatus;
  readonly timestampMs: number;
}

export interface HealthCheckUseCase {
  execute(): Promise<HealthReport>;
}
