import type {
  AffectedEntityRef,
  AgentAffectedDomain,
  AgentApprovalMode,
  AgentProposalPayload,
  WorkspaceAnalyticsInput,
  WorkspaceAnalyticsResult,
  WorkspaceReadInput,
  WorkspaceReadResult,
} from "@repo/contracts";
import type { TurnEvidence } from "../../../domain/policies/turn-evidence";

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
  readonly affectedEntities?: readonly AffectedEntityRef[];
  readonly indexItems: readonly EntityToIndex[];
}

export interface WorkspaceUndoResult {
  readonly summary: string;
  readonly affectedDomains: readonly AgentAffectedDomain[];
  readonly indexItems?: readonly EntityToIndex[];
  readonly deletedIndexItems?: readonly Pick<EntityToIndex, "entityType" | "entityId">[];
}

export interface WorkspaceGatewayPort {
  executeProposal(input: {
    userId: string;
    timezone: string;
    payload: AgentProposalPayload;
    automaticallyApply?: boolean;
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
  readonly nowIso: string;
  readonly userText?: string;
  readonly requestedScopeText?: string;
  readonly approvalMode?: AgentApprovalMode;
  readonly activeProjectId?: string;
  readonly activeEntityId?: string;
  readonly abortSignal?: AbortSignal;
  /** Filled in by the read tools; shared with the streamed-UI policy for this turn. */
  readonly evidence?: TurnEvidence;
}

export interface WorkspaceToolFactoryPort {
  readAnalytics(input: WorkspaceAnalyticsInput, context: Pick<WorkspaceToolFactoryContext,
    "verifiedUserId" | "userTimezone" | "activeProjectId">): Promise<WorkspaceAnalyticsResult>;
  readWorkspace(input: WorkspaceReadInput, context: Pick<WorkspaceToolFactoryContext,
    "verifiedUserId" | "userTimezone" | "activeProjectId">): Promise<WorkspaceReadResult>;
  createToolsForTurn(
    ctx: WorkspaceToolFactoryContext
  ): Record<string, unknown>;
}
