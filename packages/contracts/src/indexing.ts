import { z } from "zod";

export const WORKSPACE_EMBEDDING_ENTITY_TYPES = [
  "note",
  "operation",
  "task",
] as const;

export const WorkspaceEmbeddingEntityTypeSchema = z.enum(
  WORKSPACE_EMBEDDING_ENTITY_TYPES
);

export type WorkspaceEmbeddingEntityType = z.infer<
  typeof WorkspaceEmbeddingEntityTypeSchema
>;

export const DEFAULT_EMBEDDING_MODEL = "bge-small-en-v1.5" as const;
export const EMBEDDING_DIMENSIONS = 384 as const;
export const MAX_EMBEDDING_SNIPPET_LENGTH = 400 as const;

export const IndexWorkspaceEntityRequestSchema = z.discriminatedUnion(
  "operation",
  [
    z.object({
      operation: z.literal("upsert"),
      userId: z.string().min(1),
      entityType: WorkspaceEmbeddingEntityTypeSchema,
      entityId: z.string().min(1),
      title: z.string().max(400).default(""),
      content: z.string().max(100_000).default(""),
      embeddingModel: z.string().min(1).max(120).optional(),
    }),
    z.object({
      operation: z.literal("delete"),
      userId: z.string().min(1),
      entityType: WorkspaceEmbeddingEntityTypeSchema,
      entityId: z.string().min(1),
    }),
  ]
);

export type IndexWorkspaceEntityRequest = z.infer<
  typeof IndexWorkspaceEntityRequestSchema
>;

export const VectorSearchRequestSchema = z.object({
  query: z.string().trim().min(1).max(2000),
  entityTypes: z.array(WorkspaceEmbeddingEntityTypeSchema).optional(),
  limit: z.number().int().min(1).max(50).default(10),
});

export type VectorSearchRequest = z.infer<typeof VectorSearchRequestSchema>;

export const VectorSearchHitSchema = z.object({
  id: z.string(),
  entityType: WorkspaceEmbeddingEntityTypeSchema,
  entityId: z.string(),
  snippet: z.string(),
  distance: z.number(),
  similarity: z.number(),
  updatedAt: z.number().int(),
});

export type VectorSearchHit = z.infer<typeof VectorSearchHitSchema>;
