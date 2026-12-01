import type { VectorSearchHit, VectorSearchRequest } from "@repo/contracts";
import {
  assertValidEmbeddingVector,
  l2NormalizeVector,
  normalizeTextForEmbedding,
} from "../../domain/policies/indexing-policy";
import type { SearchVectorsUseCase } from "../ports/inbound/search-vectors-use-case";
import type { EmbeddingPort } from "../ports/outbound/embedding-port";
import type { VectorStorePort } from "../ports/outbound/vector-store-port";

export interface SearchVectorsServiceDeps {
  readonly embeddings: EmbeddingPort;
  readonly vectorStore: VectorStorePort;
}

export class SearchVectorsService implements SearchVectorsUseCase {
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
