import {
  DEFAULT_EMBEDDING_MODEL,
  EMBEDDING_DIMENSIONS,
} from "@repo/contracts";
import type { EmbeddingPort } from "../../../application/ports/outbound/embedding-port";
import type { EmbeddingRuntimeStatus } from "../../../domain/entities/vector-document";
import {
  assertValidEmbeddingVector,
  l2NormalizeVector,
} from "../../../domain/policies/indexing-policy";

type FeatureExtractionOutput = {
  data: Float32Array | number[];
};

type FeatureExtractionPipeline = (
  text: string,
  options: { pooling: "mean"; normalize: boolean }
) => Promise<FeatureExtractionOutput>;

export interface LocalOnnxEmbeddingConfig {
  readonly huggingFaceModelId?: string;
  readonly modelName?: string;
  readonly cacheDir?: string;
}

export class LocalOnnxEmbeddingAdapter implements EmbeddingPort {
  readonly modelName: string;
  readonly dimensions = EMBEDDING_DIMENSIONS;

  private readonly huggingFaceModelId: string;
  private readonly cacheDir: string | undefined;
  private pipelinePromise: Promise<FeatureExtractionPipeline> | null = null;
  private state: EmbeddingRuntimeStatus["state"] = "cold";
  private lastError: string | undefined;

  constructor(config: LocalOnnxEmbeddingConfig = {}) {
    this.huggingFaceModelId =
      config.huggingFaceModelId ?? "Xenova/bge-small-en-v1.5";
    this.modelName = config.modelName ?? DEFAULT_EMBEDDING_MODEL;
    this.cacheDir =
      config.cacheDir ?? process.env.EMBEDDING_CACHE_DIR?.trim() ?? undefined;
  }

  private loadPipeline(): Promise<FeatureExtractionPipeline> {
    if (this.pipelinePromise) {
      return this.pipelinePromise;
    }

    this.state = "loading";
    this.lastError = undefined;

    this.pipelinePromise = (async () => {
      try {
        const transformers = await import("@huggingface/transformers");
        if (this.cacheDir) {
          transformers.env.cacheDir = this.cacheDir;
        }
        const extractor = await transformers.pipeline(
          "feature-extraction",
          this.huggingFaceModelId,
          { dtype: "q8" }
        );
        this.state = "ready";
        return extractor as unknown as FeatureExtractionPipeline;
      } catch (error) {
        this.state = "failed";
        this.lastError =
          error instanceof Error ? error.message : "Failed to load ONNX model.";
        this.pipelinePromise = null;
        throw error;
      }
    })();

    return this.pipelinePromise;
  }

  async warmup(): Promise<void> {
    await this.loadPipeline();
  }

  async embed(text: string): Promise<number[]> {
    const extractor = await this.loadPipeline();
    const output = await extractor(text, {
      pooling: "mean",
      normalize: true,
    });
    const vector = Array.from(output.data, (v) => Number(v));
    assertValidEmbeddingVector(vector, this.dimensions);
    return l2NormalizeVector(vector);
  }

  getStatus(): EmbeddingRuntimeStatus {
    return {
      model: this.modelName,
      dimensions: this.dimensions,
      state: this.state,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }
}
