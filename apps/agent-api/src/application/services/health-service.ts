import type {
  HealthCheckUseCase,
  HealthReport,
} from "../ports/inbound/health-check-use-case";
import type { EmbeddingPort } from "../ports/outbound/embedding-port";
import type { VectorStorePort } from "../ports/outbound/vector-store-port";

export interface HealthServiceDeps {
  readonly vectorStore: VectorStorePort;
  readonly embeddings: EmbeddingPort;
  readonly nowMs?: () => number;
}

export class HealthService implements HealthCheckUseCase {
  private readonly nowMs: () => number;

  constructor(private readonly deps: HealthServiceDeps) {
    this.nowMs = deps.nowMs ?? (() => Date.now());
  }

  async execute(): Promise<HealthReport> {
    const startMs = this.nowMs();
    let tursoOk = false;
    try {
      tursoOk = await this.deps.vectorStore.healthCheck();
    } catch {
      tursoOk = false;
    }
    const latencyMs = Math.max(0, this.nowMs() - startMs);
    const embeddings = this.deps.embeddings.getStatus();
    const status =
      tursoOk && embeddings.state !== "failed" ? "healthy" : "degraded";

    return {
      status,
      turso: {
        ok: tursoOk,
        latencyMs,
      },
      embeddings,
      timestampMs: this.nowMs(),
    };
  }
}
