import type {
  IndexableEntityType,
  VectorDocumentToStore,
  VectorSearchMatch,
  VectorSearchQuery,
} from "../../../domain/entities/vector-document";

export interface ExistingEmbeddingMeta {
  readonly contentHash: string;
  readonly embeddingModel: string;
}

export interface VectorStorePort {
  getExistingMeta(
    userId: string,
    entityType: IndexableEntityType,
    entityId: string
  ): Promise<ExistingEmbeddingMeta | null>;
  upsertDocument(document: VectorDocumentToStore): Promise<{ id: string }>;
  deleteDocument(
    userId: string,
    entityType: IndexableEntityType,
    entityId: string
  ): Promise<boolean>;
  searchUserDocuments(query: VectorSearchQuery): Promise<VectorSearchMatch[]>;
  healthCheck(): Promise<boolean>;
}
