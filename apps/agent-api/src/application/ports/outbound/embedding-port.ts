import type { EmbeddingRuntimeStatus } from "../../../domain/entities/vector-document";

export interface EmbeddingPort {
  readonly modelName: string;
  readonly dimensions: number;
  embed(text: string): Promise<number[]>;
  warmup(): Promise<void>;
  getStatus(): EmbeddingRuntimeStatus;
}
