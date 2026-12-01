import type { IndexWorkspaceEntityRequest } from "@repo/contracts";

export interface IndexEntityResult {
  readonly status: "indexed" | "unchanged" | "deleted";
  readonly entityType: IndexWorkspaceEntityRequest["entityType"];
  readonly entityId: string;
  readonly embeddingModel?: string;
}

export interface IndexEntityUseCase {
  execute(request: IndexWorkspaceEntityRequest): Promise<IndexEntityResult>;
}
