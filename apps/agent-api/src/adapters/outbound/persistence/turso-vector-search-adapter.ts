import type { Client } from "@libsql/client";
import { createHash } from "node:crypto";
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
  buildBoundedSnippet,
  computeSimilarityFromCosineDistance,
  normalizeTextForEmbedding,
  OPERATION_STEP_HASH_PREFIX,
} from "../../../domain/policies/indexing-policy";

const ENTITY_SOURCE = {
  task: { table: "tasks", owner: "user_id", content: "description" },
  note: { table: "notes", owner: "user_id", content: "content" },
  operation: { table: "operations", owner: "owner_id", content: "summary" },
} as const;

const LIVE_SOURCE_JOIN = `
  LEFT JOIN tasks t ON e.entity_type = 'task' AND t.id = e.entity_id
  LEFT JOIN notes n ON e.entity_type = 'note' AND n.id = e.entity_id
  LEFT JOIN operations o ON e.entity_type = 'operation' AND o.id = e.entity_id
`;
const LIVE_ACCESS = `(
  (o.id IS NOT NULL AND o.owner_id = actor.id)
  OR ((t.id IS NOT NULL OR n.id IS NOT NULL) AND (
    (coalesce(t.project_id, n.project_id) IS NULL AND coalesce(t.user_id, n.user_id) = actor.id)
    OR EXISTS (SELECT 1 FROM project_members p
      WHERE p.project_id = coalesce(t.project_id, n.project_id) AND p.user_id = actor.id)
  ))
)`;
const FRESH = `coalesce(t.updated_at, n.updated_at, o.updated_at) = e.updated_at`;
const INDEX_FORMAT_CURRENT = `(e.entity_type <> 'operation' OR e.content_hash LIKE '${OPERATION_STEP_HASH_PREFIX}%')`;

const operationContent = (summary: string) => `substr(${summary} || char(10) || coalesce((
  SELECT group_concat(entry, char(10)) FROM (
    SELECT substr(json_extract(step.value, '$.title'), 1, 300) || ': ' ||
      substr(coalesce(json_extract(step.value, '$.bodyMarkdown'), ''), 1, 4000) AS entry
    FROM json_each(CASE WHEN json_valid(v.steps_snapshot_json) THEN v.steps_snapshot_json ELSE '[]' END) step
    WHERE step.type = 'object'
    ORDER BY CAST(step.key AS INTEGER)
  )
), ''), 1, 24000)`;

export class TursoVectorSearchAdapter implements VectorStorePort {
  constructor(
    private readonly client: Client = libsqlClient,
    private readonly verifySourceAccess = true,
  ) {}

  async resolveIndexSource(userId: string, entityType: IndexableEntityType, entityId: string) {
    if (!this.verifySourceAccess) return undefined;
    const { table, owner, content } = ENTITY_SOURCE[entityType];
    const isOperation = entityType === "operation";
    const member = isOperation ? `(s.owner_id = ? OR EXISTS (
      SELECT 1 FROM operation_members m WHERE m.operation_id = s.id AND m.user_id = ?
    ) OR (s.share_with_project = 1 AND EXISTS (
      SELECT 1 FROM project_members p WHERE p.project_id = s.project_id AND p.user_id = ?
    )))` : `((s.project_id IS NULL AND s.user_id = ?) OR EXISTS (
      SELECT 1 FROM project_members p WHERE p.project_id = s.project_id AND p.user_id = ?
    ))`;
    const { rows: [row] } = await this.client.execute({
      sql: `SELECT s.${owner} AS owner_id, s.updated_at, s.title,
        ${isOperation ? operationContent("s.summary") : `substr(s.${content}, 1, 24000)`} AS content
        FROM ${table} s ${isOperation ? "LEFT JOIN operation_versions v ON v.operation_id = s.id AND v.version_number = s.current_version" : ""}
        WHERE s.id = ? AND ${member}`,
      args: isOperation ? [entityId, userId, userId, userId] : [entityId, userId, userId],
    });
    return row ? {
      ownerId: String(row.owner_id), updatedAt: Number(row.updated_at), title: String(row.title),
      content: String(row.content ?? ""),
    } : null;
  }

  async markContentCurrent(input: {
    userId: string; entityType: IndexableEntityType; entityId: string;
    updatedAt: number; contentHash: string; embeddingModel: string;
  }) {
    const { table, owner } = ENTITY_SOURCE[input.entityType];
    await withDbRetry(() => this.client.execute({
      sql: `UPDATE workspace_embeddings SET updated_at = ?
        WHERE user_id = ? AND entity_type = ? AND entity_id = ? AND content_hash = ? AND embedding_model = ?
        AND EXISTS (SELECT 1 FROM ${table} s WHERE s.id = ? AND s.${owner} = ? AND s.updated_at = ?)`,
      args: [input.updatedAt, input.userId, input.entityType, input.entityId, input.contentHash, input.embeddingModel,
        input.entityId, input.userId, input.updatedAt],
    }));
  }

  async listOperationIndexRepairs(userId: string, embeddingModel: string): Promise<string[]> {
    if (!this.verifySourceAccess) return [];
    const { rows } = await this.client.execute({
      sql: `SELECT o.id FROM operations o
        LEFT JOIN workspace_embeddings e ON e.entity_type = 'operation' AND e.entity_id = o.id
        WHERE o.owner_id = ? AND (e.id IS NULL OR e.embedding_model <> ? OR NOT ${INDEX_FORMAT_CURRENT})
        ORDER BY o.updated_at DESC, o.id LIMIT 3`,
      args: [userId, embeddingModel],
    });
    return rows.map(({ id }) => String(id));
  }

  async getExistingMeta(
    userId: string,
    entityType: IndexableEntityType,
    entityId: string
  ): Promise<ExistingEmbeddingMeta | null> {
    const result = await this.client.execute({
      sql: `
        SELECT content_hash, embedding_model, updated_at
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
      updatedAt: Number(row.updated_at),
    };
  }

  async upsertDocument(document: VectorDocumentToStore): Promise<{ id: string }> {
    assertValidEmbeddingVector(document.embedding);
    const id = ulid();
    const vectorLiteral = JSON.stringify(Array.from(document.embedding));
    const { table, owner } = ENTITY_SOURCE[document.entityType];
    const versionGuard = this.verifySourceAccess
      ? `WHERE EXISTS (SELECT 1 FROM ${table} s WHERE s.id = ? AND s.${owner} = ? AND s.updated_at = ?)` : "";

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
          ) SELECT ?, ?, ?, ?, ?, ?, vector32(?), ?, ? ${versionGuard || "WHERE 1"}
          ON CONFLICT(entity_type, entity_id) DO UPDATE SET
            user_id = excluded.user_id,
            content_hash = excluded.content_hash,
            embedding_model = excluded.embedding_model,
            embedding = excluded.embedding,
            snippet = excluded.snippet,
            updated_at = excluded.updated_at
          ${this.verifySourceAccess ? "" : `WHERE workspace_embeddings.updated_at <= excluded.updated_at
            AND workspace_embeddings.user_id = excluded.user_id`}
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
          ...(this.verifySourceAccess ? [document.entityId, document.userId, document.updatedAt] : []),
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
    const { table } = ENTITY_SOURCE[entityType];
    // A collaborator may delete a shared source owned by someone else. Remove
    // the index entry only after the authoritative source is absent.
    const guard = this.verifySourceAccess
      ? `NOT EXISTS (SELECT 1 FROM ${table} s WHERE s.id = workspace_embeddings.entity_id)`
      : "user_id = ?";
    const result = await withDbRetry(() =>
      this.client.execute({
        sql: `
          DELETE FROM workspace_embeddings
          WHERE entity_type = ? AND entity_id = ? AND ${guard}
        `,
        args: this.verifySourceAccess ? [entityType, entityId] : [entityType, entityId, userId],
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
      query.userId,
      vectorLiteral,
      query.embeddingModel,
    ];

    let entityTypeClause = "";
    if (entityTypes.length > 0) {
      const placeholders = entityTypes.map(() => "?").join(", ");
      entityTypeClause = ` AND e.entity_type IN (${placeholders})`;
      args.push(...entityTypes);
    }

    args.push(this.verifySourceAccess ? Math.max(32, limit * 2) : limit);

    const result = await this.client.execute({
      sql: `
        WITH actor(id) AS (VALUES (?))
        SELECT
          e.id, e.user_id, e.entity_type, e.entity_id, e.snippet,
          e.updated_at, e.content_hash,
          vector_distance_cos(e.embedding, vector32(?)) AS distance,
          ${this.verifySourceAccess ? `coalesce(t.title, n.title, o.title) AS live_title,
              substr(coalesce(t.description, n.content, o.summary), 1, 400) AS live_content,
              case when not (${FRESH}) then case when o.id is not null then ${operationContent("o.summary")}
                else substr(coalesce(t.description, n.content, ''), 1, 24000) end end AS stale_content,
              not (${FRESH} AND ${INDEX_FORMAT_CURRENT}) AS stale`
              : "null AS live_title, null AS live_content, null AS stale_content, 0 AS stale"}
        FROM workspace_embeddings e CROSS JOIN actor
        ${this.verifySourceAccess ? `${LIVE_SOURCE_JOIN} LEFT JOIN operation_versions v ON v.operation_id = o.id AND v.version_number = o.current_version` : ""}
        WHERE ${this.verifySourceAccess ? LIVE_ACCESS : "e.user_id = actor.id"} AND e.embedding_model = ?${entityTypeClause}
        ORDER BY distance ASC, e.updated_at DESC, e.id
        LIMIT ?
      `,
      args,
    });

    return result.rows.map((row) => {
      const entityType = String(row.entity_type) as IndexableEntityType;
      const prefix = entityType === "operation" ? OPERATION_STEP_HASH_PREFIX : "";
      const currentFormat = !prefix || String(row.content_hash).startsWith(prefix);
      let contentUnchanged = !row.stale;
      if (row.stale && row.stale_content !== null) {
        const normalized = normalizeTextForEmbedding(String(row.live_title ?? ""), String(row.stale_content));
        contentUnchanged = prefix + createHash("sha256").update(normalized).digest("hex") === row.content_hash;
      }
      const distance = contentUnchanged || !currentFormat && row.stale_content === null ? Number(row.distance ?? 1) : 1;
      return {
        id: String(row.id),
        userId: String(row.user_id),
        entityType,
        entityId: String(row.entity_id),
        snippet: row.live_title == null ? String(row.snippet) : buildBoundedSnippet(String(row.live_title), String(row.live_content ?? "")),
        distance,
        similarity: computeSimilarityFromCosineDistance(distance),
        updatedAt: Number(row.updated_at),
        stale: Boolean(row.stale),
      };
    }).sort((a, b) => a.distance - b.distance || b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)).slice(0, limit);
  }

  async healthCheck(): Promise<boolean> {
    const result = await this.client.execute("SELECT 1 AS ok");
    return Number(result.rows[0]?.ok) === 1;
  }
}
