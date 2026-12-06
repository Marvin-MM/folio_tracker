import type {
  AgentMessageRole,
  AgentMessageStatus,
  AgentProposalPayload,
  AgentProposalStatus,
} from "@repo/contracts";

export interface ThreadEntity {
  readonly id: string;
  readonly userId: string;
  readonly title: string;
  readonly rollingSummary: string | null;
  readonly compactedUpToMessageId: string | null;
  readonly lastRoute: string | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ThreadMessageEntity {
  readonly id: string;
  readonly threadId: string;
  readonly userId: string;
  readonly role: AgentMessageRole;
  readonly partsJson: string;
  readonly modelUsed: string | null;
  readonly providerUsed: string | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly status: AgentMessageStatus;
  readonly createdAt: number;
}

export interface ProposalEntity {
  readonly id: string;
  readonly threadId: string;
  readonly userId: string;
  readonly proposalType: string;
  readonly summary: string;
  readonly payloadJson: string;
  readonly status: AgentProposalStatus;
  readonly expiresAt: number;
  readonly executedAt: number | null;
  readonly createdAt: number;
}

export interface ActionLogEntity {
  readonly id: string;
  readonly proposalId: string;
  readonly userId: string;
  readonly actionType: string;
  readonly beforeSnapshotJson: string | null;
  readonly afterSnapshotJson: string | null;
  readonly undoneAt: number | null;
  readonly createdAt: number;
}

export interface AgentThreadRepositoryPort {
  createThread(input: {
    userId: string;
    title: string;
    lastRoute?: string | null;
  }): Promise<ThreadEntity>;

  getThreadForUser(
    userId: string,
    threadId: string
  ): Promise<ThreadEntity | null>;

  listThreadsForUser(userId: string, limit?: number): Promise<ThreadEntity[]>;

  updateThreadMetadata(input: {
    userId: string;
    threadId: string;
    title?: string;
    lastRoute?: string | null;
    rollingSummary?: string | null;
    compactedUpToMessageId?: string | null;
  }): Promise<void>;

  deleteThreadForUser(userId: string, threadId: string): Promise<boolean>;

  appendMessage(input: {
    threadId: string;
    userId: string;
    role: AgentMessageRole;
    parts: readonly Record<string, unknown>[];
    modelUsed?: string | null;
    providerUsed?: string | null;
    inputTokens?: number | null;
    outputTokens?: number | null;
    status?: AgentMessageStatus;
  }): Promise<ThreadMessageEntity>;

  listMessagesForThread(
    userId: string,
    threadId: string,
    limit?: number
  ): Promise<ThreadMessageEntity[]>;

  completeUiToolMessage(input: {
    userId: string;
    threadId: string;
    messageId: string;
    previousPartsJson: string;
    parts: readonly Record<string, unknown>[];
  }): Promise<boolean>;

  deleteMessageForUser?(input: {
    userId: string;
    threadId: string;
    messageId: string;
  }): Promise<boolean>;

  createProposal(input: {
    threadId: string;
    userId: string;
    summary: string;
    payload: AgentProposalPayload;
    ttlMs?: number;
  }): Promise<ProposalEntity>;

  getProposalForUser(
    userId: string,
    proposalId: string
  ): Promise<ProposalEntity | null>;

  listProposalsForThread(
    userId: string,
    threadId: string
  ): Promise<Array<ProposalEntity & { actionLog: ActionLogEntity | null }>>;

  /**
   * Atomically transitions a pending, unexpired proposal owned by `userId` to
   * `'executed'`. Returns `null` if already executed, rejected, expired, or
   * owned by another user.
   */
  claimPendingProposalForExecution(input: {
    userId: string;
    proposalId: string;
    nowMs: number;
    updatedPayloadJson?: string;
  }): Promise<ProposalEntity | null>;

  rejectProposal(input: {
    userId: string;
    proposalId: string;
  }): Promise<ProposalEntity | null>;

  markProposalUndone(input: {
    userId: string;
    proposalId: string;
  }): Promise<void>;

  createActionLog(input: {
    proposalId: string;
    userId: string;
    actionType: string;
    beforeSnapshot: unknown;
    afterSnapshot: unknown;
  }): Promise<ActionLogEntity>;

  getActionLogForUser(
    userId: string,
    actionLogId: string
  ): Promise<ActionLogEntity | null>;

  /**
   * Atomically claims an un-undone action log within the 24-hour undo window
   * owned by `userId`. Returns `null` if not found, already undone, or expired.
   */
  claimActionLogForUndo(input: {
    userId: string;
    actionLogId: string;
    nowMs: number;
    undoWindowMs: number;
  }): Promise<ActionLogEntity | null>;

}
