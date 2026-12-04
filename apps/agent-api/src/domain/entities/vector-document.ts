export type IndexableEntityType = "note" | "operation" | "task";

export interface VectorDocumentToStore {
  readonly userId: string;
  readonly entityType: IndexableEntityType;
  readonly entityId: string;
  readonly contentHash: string;
  readonly embeddingModel: string;
  readonly embedding: readonly number[];
  readonly snippet: string;
  readonly updatedAt: number;
}

export interface VectorSearchQuery {
  readonly userId: string;
  readonly embeddingModel: string;
  readonly queryEmbedding: readonly number[];
  readonly entityTypes?: readonly IndexableEntityType[];
  readonly limit: number;
}

export interface VectorSearchMatch {
  readonly id: string;
  readonly userId: string;
  readonly entityType: IndexableEntityType;
  readonly entityId: string;
  readonly snippet: string;
  readonly distance: number;
  readonly similarity: number;
  readonly updatedAt: number;
  readonly stale?: boolean;
}

export interface EmbeddingRuntimeStatus {
  readonly model: string;
  readonly dimensions: number;
  readonly state: "cold" | "loading" | "ready" | "failed";
  readonly lastError?: string;
}
