import {
  DEFAULT_EMBEDDING_MODEL,
  type IndexWorkspaceEntityRequest,
} from "@repo/contracts";
import {
  assertValidEmbeddingVector,
  buildBoundedSnippet,
  l2NormalizeVector,
  normalizeTextForEmbedding,
  OPERATION_STEP_HASH_PREFIX,
} from "../../domain/policies/indexing-policy";
import type {
  IndexEntityResult,
  IndexEntityUseCase,
} from "../ports/inbound/index-entity-use-case";
import type { EmbeddingPort } from "../ports/outbound/embedding-port";
import type { ContentHasherPort } from "../ports/outbound/hash-port";
import type { VectorStorePort } from "../ports/outbound/vector-store-port";

export interface IndexEntityServiceDeps {
  readonly embeddings: EmbeddingPort;
  readonly vectorStore: VectorStorePort;
  readonly hasher: ContentHasherPort;
  readonly nowMs?: () => number;
}

export class IndexEntityService implements IndexEntityUseCase {
  private readonly nowMs: () => number;

  constructor(private readonly deps: IndexEntityServiceDeps) {
    this.nowMs = deps.nowMs ?? (() => Date.now());
  }

  async execute(
    request: IndexWorkspaceEntityRequest
  ): Promise<IndexEntityResult> {
    if (request.operation === "delete") {
      await this.deps.vectorStore.deleteDocument(
        request.userId,
        request.entityType,
        request.entityId
      );
      return {
        status: "deleted",
        entityType: request.entityType,
        entityId: request.entityId,
      };
    }

    const source = await this.deps.vectorStore.resolveIndexSource?.(request.userId, request.entityType, request.entityId);
    if (source === null) return { status: "unchanged", entityType: request.entityType, entityId: request.entityId };
    const ownerId = source?.ownerId ?? request.userId;
    const updatedAt = source?.updatedAt ?? this.nowMs();
    const title = source?.title ?? request.title;
    const content = source?.content ?? request.content;
    const embeddingModel =
      request.embeddingModel ??
      this.deps.embeddings.modelName ??
      DEFAULT_EMBEDDING_MODEL;
    const normalizedText = normalizeTextForEmbedding(
      title,
      content
    );
    const prefix = source && request.entityType === "operation" ? OPERATION_STEP_HASH_PREFIX : "";
    const contentHash = prefix + this.deps.hasher.sha256Hex(normalizedText);

    const existing = await this.deps.vectorStore.getExistingMeta(
      ownerId,
      request.entityType,
      request.entityId
    );
    if (
      existing &&
      existing.contentHash === contentHash &&
      existing.embeddingModel === embeddingModel
    ) {
      if (source && existing.updatedAt !== updatedAt) {
        await this.deps.vectorStore.markContentCurrent?.({
          userId: ownerId, entityType: request.entityType, entityId: request.entityId,
          updatedAt, contentHash, embeddingModel,
        });
      }
      return {
        status: "unchanged",
        entityType: request.entityType,
        entityId: request.entityId,
        embeddingModel,
      };
    }

    const rawVector = await this.deps.embeddings.embed(normalizedText);
    assertValidEmbeddingVector(rawVector, this.deps.embeddings.dimensions);
    const normalizedVector = l2NormalizeVector(rawVector);
    const snippet = buildBoundedSnippet(title, content);

    await this.deps.vectorStore.upsertDocument({
      userId: ownerId,
      entityType: request.entityType,
      entityId: request.entityId,
      contentHash,
      embeddingModel,
      embedding: normalizedVector,
      snippet,
      updatedAt,
    });

    return {
      status: "indexed",
      entityType: request.entityType,
      entityId: request.entityId,
      embeddingModel,
    };
  }
}
