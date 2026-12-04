import type {
  IndexableEntityType,
  VectorDocumentToStore,
  VectorSearchMatch,
  VectorSearchQuery,
} from "../../../domain/entities/vector-document";

export interface ExistingEmbeddingMeta {
  readonly contentHash: string;
  readonly embeddingModel: string;
  readonly updatedAt?: number;
}

export interface VectorStorePort {
  resolveIndexSource?(userId: string, entityType: IndexableEntityType, entityId: string): Promise<{
    ownerId: string; updatedAt: number; title: string; content: string;
  } | null | undefined>;
  getExistingMeta(
    userId: string,
    entityType: IndexableEntityType,
    entityId: string
  ): Promise<ExistingEmbeddingMeta | null>;
  markContentCurrent?(input: {
    userId: string; entityType: IndexableEntityType; entityId: string;
    updatedAt: number; contentHash: string; embeddingModel: string;
  }): Promise<void>;
  listOperationIndexRepairs?(userId: string, embeddingModel: string): Promise<string[]>;
  upsertDocument(document: VectorDocumentToStore): Promise<{ id: string }>;
  deleteDocument(
    userId: string,
    entityType: IndexableEntityType,
    entityId: string
  ): Promise<boolean>;
  searchUserDocuments(query: VectorSearchQuery): Promise<VectorSearchMatch[]>;
  healthCheck(): Promise<boolean>;
}
