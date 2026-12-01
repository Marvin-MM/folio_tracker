import type { Client } from "@libsql/client";
import { ulid } from "ulidx";
import { libsqlClient, withDbRetry } from "@repo/db";
import type {
  ExistingEmbeddingMeta,
  VectorStorePort,
} from "../../../application/ports/outbound/vector-store-port";
import type {
  IndexableEntityType,
  VectorDocumentToStore,
  VectorSearchMatch,
  VectorSearchQuery,
} from "../../../domain/entities/vector-document";
import {
  assertValidEmbeddingVector,
  computeSimilarityFromCosineDistance,
} from "../../../domain/policies/indexing-policy";

/**
 * Exact user-scoped Turso / libSQL vector store backed by `F32_BLOB(384)`.
 * Uses `WHERE user_id = ? AND embedding_model = ? ORDER BY vector_distance_cos(...) ASC`
 * so recall is 100% per user with zero cross-tenant bleed.
 */
export class TursoVectorSearchAdapter implements VectorStorePort {
  constructor(private readonly client: Client = libsqlClient) {}

  async getExistingMeta(
    userId: string,
    entityType: IndexableEntityType,
    entityId: string
  ): Promise<ExistingEmbeddingMeta | null> {
    const result = await this.client.execute({
      sql: `
        SELECT content_hash, embedding_model
        FROM workspace_embeddings
        WHERE user_id = ? AND entity_type = ? AND entity_id = ?
        LIMIT 1
      `,
      args: [userId, entityType, entityId],
    });

    const row = result.rows[0];
    if (!row) return null;

    return {
      contentHash: String(row.content_hash),
      embeddingModel: String(row.embedding_model),
    };
  }

  async upsertDocument(document: VectorDocumentToStore): Promise<{ id: string }> {
    assertValidEmbeddingVector(document.embedding);
    const id = ulid();
    const vectorLiteral = JSON.stringify(Array.from(document.embedding));

    await withDbRetry(() =>
      this.client.execute({
        sql: `
          INSERT INTO workspace_embeddings (
            id,
            user_id,
            entity_type,
            entity_id,
            content_hash,
            embedding_model,
            embedding,
            snippet,
            updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, vector32(?), ?, ?)
          ON CONFLICT(entity_type, entity_id) DO UPDATE SET
            content_hash = excluded.content_hash,
            embedding_model = excluded.embedding_model,
            embedding = excluded.embedding,
            snippet = excluded.snippet,
            updated_at = excluded.updated_at
          WHERE workspace_embeddings.user_id = excluded.user_id
        `,
        args: [
          id,
          document.userId,
          document.entityType,
          document.entityId,
          document.contentHash,
          document.embeddingModel,
          vectorLiteral,
          document.snippet,
          document.updatedAt,
        ],
      })
    );

    return { id };
  }

  async deleteDocument(
    userId: string,
    entityType: IndexableEntityType,
    entityId: string
  ): Promise<boolean> {
    const result = await withDbRetry(() =>
      this.client.execute({
        sql: `
          DELETE FROM workspace_embeddings
          WHERE user_id = ? AND entity_type = ? AND entity_id = ?
        `,
        args: [userId, entityType, entityId],
      })
    );

    return (result.rowsAffected ?? 0) > 0;
  }

  async searchUserDocuments(
    query: VectorSearchQuery
  ): Promise<VectorSearchMatch[]> {
    assertValidEmbeddingVector(query.queryEmbedding);
    const limit = Math.max(1, Math.min(50, Math.floor(query.limit)));
    const vectorLiteral = JSON.stringify(Array.from(query.queryEmbedding));

    const entityTypes = query.entityTypes?.filter(Boolean) ?? [];
    const args: (string | number)[] = [
      vectorLiteral,
      query.userId,
      query.embeddingModel,
    ];

    let entityTypeClause = "";
    if (entityTypes.length > 0) {
      const placeholders = entityTypes.map(() => "?").join(", ");
      entityTypeClause = ` AND entity_type IN (${placeholders})`;
      args.push(...entityTypes);
    }

    args.push(limit);

    const result = await this.client.execute({
      sql: `
        SELECT
          id,
          user_id,
          entity_type,
          entity_id,
          snippet,
          updated_at,
          vector_distance_cos(embedding, vector32(?)) AS distance
        FROM workspace_embeddings
        WHERE user_id = ? AND embedding_model = ?${entityTypeClause}
        ORDER BY distance ASC, updated_at DESC
        LIMIT ?
      `,
      args,
    });

    return result.rows.map((row) => {
      const distance = Number(row.distance ?? 1);
      return {
        id: String(row.id),
        userId: String(row.user_id),
        entityType: String(row.entity_type) as IndexableEntityType,
        entityId: String(row.entity_id),
        snippet: String(row.snippet),
        distance,
        similarity: computeSimilarityFromCosineDistance(distance),
        updatedAt: Number(row.updated_at),
      };
    });
  }

  async healthCheck(): Promise<boolean> {
    const result = await this.client.execute("SELECT 1 AS ok");
    return Number(result.rows[0]?.ok) === 1;
  }
}
