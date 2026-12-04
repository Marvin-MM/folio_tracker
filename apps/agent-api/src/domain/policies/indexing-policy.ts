import {
  AgentValidationError,
  EmbeddingDimensionError,
} from "../errors/agent-errors";

export const REQUIRED_EMBEDDING_DIMENSIONS = 384;
export const MAX_SNIPPET_CHARS = 400;
export const MAX_EMBEDDING_TEXT_CHARS = 12_000;
export const OPERATION_STEP_HASH_PREFIX = "steps-v1:";

export function sanitizeControlChars(input: string): string {
  return input.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ");
}

export function normalizeTextForEmbedding(
  title: string,
  content: string
): string {
  const cleanTitle = sanitizeControlChars(title).replace(/\s+/g, " ").trim();
  const cleanContent = sanitizeControlChars(content)
    .replace(/\s+/g, " ")
    .trim();

  const combined = [cleanTitle, cleanContent].filter(Boolean).join("\n\n");
  if (!combined) {
    throw new AgentValidationError(
      "Cannot index an entity with both empty title and empty content."
    );
  }

  return combined.length > MAX_EMBEDDING_TEXT_CHARS
    ? combined.slice(0, MAX_EMBEDDING_TEXT_CHARS)
    : combined;
}

export function buildBoundedSnippet(
  title: string,
  content: string,
  maxChars: number = MAX_SNIPPET_CHARS
): string {
  const cleanTitle = sanitizeControlChars(title).replace(/\s+/g, " ").trim();
  const cleanContent = sanitizeControlChars(content)
    .replace(/\s+/g, " ")
    .trim();

  const joined =
    cleanTitle && cleanContent
      ? `${cleanTitle} — ${cleanContent}`
      : cleanTitle || cleanContent;

  if (joined.length <= maxChars) {
    return joined;
  }

  return `${joined.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

export function assertValidEmbeddingVector(
  vector: readonly number[],
  expectedDims: number = REQUIRED_EMBEDDING_DIMENSIONS
): void {
  if (vector.length !== expectedDims) {
    throw new EmbeddingDimensionError(expectedDims, vector.length);
  }

  for (let i = 0; i < vector.length; i += 1) {
    const val = vector[i];
    if (typeof val !== "number" || !Number.isFinite(val)) {
      throw new AgentValidationError(
        `Embedding vector contains a non-finite number at index ${i}.`
      );
    }
  }
}

export function l2NormalizeVector(vector: readonly number[]): number[] {
  let normSq = 0;
  for (let i = 0; i < vector.length; i += 1) {
    const v = vector[i] ?? 0;
    normSq += v * v;
  }
  if (normSq === 0) {
    return vector.map(() => 0);
  }
  const invNorm = 1 / Math.sqrt(normSq);
  return vector.map((v) => v * invNorm);
}

export function computeSimilarityFromCosineDistance(distance: number): number {
  if (!Number.isFinite(distance)) return 0;
  const similarity = 1 - distance;
  return Math.max(-1, Math.min(1, similarity));
}
