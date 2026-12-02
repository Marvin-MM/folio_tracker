import type {
  AgentAffectedDomain,
  AgentProposalPayload,
} from "@repo/contracts";

export interface EntityToIndex {
  readonly entityType: "note" | "operation" | "task";
  readonly entityId: string;
  readonly title: string;
  readonly content: string;
}

export interface WorkspaceExecutionResult {
  readonly summary: string;
  readonly affectedDomains: readonly AgentAffectedDomain[];
  readonly beforeSnapshot: Record<string, unknown>;
  readonly afterSnapshot: Record<string, unknown>;
  readonly createdEntityUrl?: string;
  readonly indexItems: readonly EntityToIndex[];
}

export interface WorkspaceUndoResult {
  readonly summary: string;
  readonly affectedDomains: readonly AgentAffectedDomain[];
}

export interface WorkspaceGatewayPort {
  executeProposal(input: {
    userId: string;
    timezone: string;
    payload: AgentProposalPayload;
  }): Promise<WorkspaceExecutionResult>;

  undoAction(input: {
    userId: string;
    timezone: string;
    actionType: string;
    beforeSnapshot: Record<string, unknown>;
    afterSnapshot: Record<string, unknown>;
  }): Promise<WorkspaceUndoResult>;
}

export interface WorkspaceToolFactoryContext {
  readonly verifiedUserId: string;
  readonly threadId: string;
  readonly userTimezone: string;
  readonly nowLocalIso: string;
  readonly abortSignal?: AbortSignal;
}

export interface WorkspaceToolFactoryPort {
  createToolsForTurn(
    ctx: WorkspaceToolFactoryContext
  ): Record<string, unknown>;
}
