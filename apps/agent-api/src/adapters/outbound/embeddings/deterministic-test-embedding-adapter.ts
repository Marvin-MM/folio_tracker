import {
  DEFAULT_EMBEDDING_MODEL,
  EMBEDDING_DIMENSIONS,
} from "@repo/contracts";
import type { EmbeddingPort } from "../../../application/ports/outbound/embedding-port";
import type { EmbeddingRuntimeStatus } from "../../../domain/entities/vector-document";
import { l2NormalizeVector } from "../../../domain/policies/indexing-policy";

function fnv1a32(input: string, seed = 0x811c9dc5): number {
  let hash = seed;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Deterministic 384-dimensional unit-vector embedding test double for Vitest.
 * Uses signed feature hashing over normalized tokens so lexically related texts
 * achieve high cosine similarity with zero network or ONNX weight downloads.
 */
export class DeterministicTestEmbeddingAdapter implements EmbeddingPort {
  readonly modelName: string;
  readonly dimensions = EMBEDDING_DIMENSIONS;
  private ready = true;

  constructor(options?: { modelName?: string }) {
    this.modelName = options?.modelName ?? DEFAULT_EMBEDDING_MODEL;
  }

  async warmup(): Promise<void> {
    this.ready = true;
  }

  async embed(text: string): Promise<number[]> {
    const vector = new Array<number>(this.dimensions).fill(0);
    const tokens = text
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .split(/\s+/)
      .filter((token) => token.length > 0);

    if (tokens.length === 0) {
      vector[0] = 1;
      return vector;
    }

    for (const token of tokens) {
      const idx1 = fnv1a32(token, 0x811c9dc5) % this.dimensions;
      const sign1 = (fnv1a32(token, 0x9e3779b9) & 1) === 0 ? 1 : -1;
      vector[idx1] = (vector[idx1] ?? 0) + sign1;

      const idx2 = fnv1a32(`bi:${token}`, 0x811c9dc5) % this.dimensions;
      const sign2 = (fnv1a32(`bi:${token}`, 0x9e3779b9) & 1) === 0 ? 0.5 : -0.5;
      vector[idx2] = (vector[idx2] ?? 0) + sign2;
    }

    return l2NormalizeVector(vector);
  }

  getStatus(): EmbeddingRuntimeStatus {
    return {
      model: this.modelName,
      dimensions: this.dimensions,
      state: this.ready ? "ready" : "cold",
    };
  }
}
