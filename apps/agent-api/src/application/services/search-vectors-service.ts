import type { VectorSearchHit, VectorSearchRequest } from "@repo/contracts";
import {
  assertValidEmbeddingVector,
  l2NormalizeVector,
  normalizeTextForEmbedding,
} from "../../domain/policies/indexing-policy";
import type { SearchVectorsUseCase } from "../ports/inbound/search-vectors-use-case";
import type { IndexEntityUseCase } from "../ports/inbound/index-entity-use-case";
import type { EmbeddingPort } from "../ports/outbound/embedding-port";
import type { VectorStorePort } from "../ports/outbound/vector-store-port";

export interface SearchVectorsServiceDeps {
  readonly embeddings: EmbeddingPort;
  readonly vectorStore: VectorStorePort;
  readonly indexEntity?: IndexEntityUseCase;
}

export class SearchVectorsService implements SearchVectorsUseCase {
  private readonly refreshing = new Set<string>();
  constructor(private readonly deps: SearchVectorsServiceDeps) {}

  async execute(
    userId: string,
    request: VectorSearchRequest
  ): Promise<VectorSearchHit[]> {
    const normalizedQuery = normalizeTextForEmbedding("", request.query);
    const rawVector = await this.deps.embeddings.embed(normalizedQuery);
    assertValidEmbeddingVector(rawVector, this.deps.embeddings.dimensions);
    const queryEmbedding = l2NormalizeVector(rawVector);

    const matches = await this.deps.vectorStore.searchUserDocuments({
      userId,
      embeddingModel: this.deps.embeddings.modelName,
      queryEmbedding,
      entityTypes: request.entityTypes,
      limit: request.limit,
    });
    const indexEntity = this.deps.indexEntity;
    if (indexEntity) {
      const refresh = (entityType: (typeof matches)[number]["entityType"], entityId: string) => {
        const key = `${entityType}:${entityId}`;
        if (this.refreshing.has(key) || this.refreshing.size >= 12) return;
        this.refreshing.add(key);
        void indexEntity.execute({ operation: "upsert", userId, entityType, entityId, title: "", content: "" })
          .catch(() => {}).finally(() => this.refreshing.delete(key));
      };
      for (const { entityType, entityId } of matches.filter(({ stale }) => stale).slice(0, 3)) {
        refresh(entityType, entityId);
      }
      if (!request.entityTypes?.length || request.entityTypes.includes("operation")) {
        void this.deps.vectorStore.listOperationIndexRepairs?.(userId, this.deps.embeddings.modelName)
          .then((ids) => ids.forEach((id) => refresh("operation", id))).catch(() => {});
      }
    }

    return matches.map((match) => ({
      id: match.id,
      entityType: match.entityType,
      entityId: match.entityId,
      snippet: match.snippet,
      distance: match.distance,
      similarity: match.similarity,
      updatedAt: match.updatedAt,
    }));
  }
}
