import {
  AgentProposalPayloadSchema,
  type AgentProposalPayload,
  type ExecuteProposalResponse,
  type RejectProposalResponse,
  type UndoActionResponse,
} from "@repo/contracts";
import {
  AgentConflictError,
  AgentNotFoundError,
  AgentValidationError,
} from "../../domain/errors/agent-errors";
import { isAllowedProposalReview } from "../../domain/policies/reviewed-proposal-policy";
import type { IndexEntityUseCase } from "../ports/inbound/index-entity-use-case";
import type { AgentThreadRepositoryPort } from "../ports/outbound/agent-thread-repository-port";
import type { WorkspaceGatewayPort } from "../ports/outbound/workspace-gateway-port";

export const UNDO_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface ProposalTransaction {
  threadRepo: AgentThreadRepositoryPort;
  workspace: WorkspaceGatewayPort;
  afterCommit: (effect: () => Promise<unknown>) => void;
}

export interface ProposalUnitOfWork {
  run<T>(operation: (tx: ProposalTransaction) => Promise<T>): Promise<T>;
}

export class ProposalLifecycleService {
  constructor(
    private readonly transactions: ProposalUnitOfWork,
    private readonly indexEntity?: IndexEntityUseCase,
    private readonly now = Date.now,
  ) {}

  async executeProposal(input: {
    userId: string;
    timezone: string;
    proposalId: string;
    editedPayload?: unknown;
    automaticallyApply?: boolean;
  }): Promise<ExecuteProposalResponse> {
    return this.transactions.run(async ({ threadRepo, workspace, afterCommit }) => {
      const existing = await threadRepo.getProposalForUser(
        input.userId,
        input.proposalId
      );
      if (!existing) {
        throw new AgentNotFoundError("Proposal not found.");
      }

      const nowMs = this.now();
      if (existing.status !== "pending") {
        throw new AgentConflictError(
          `Proposal has already been ${existing.status}.`
        );
      }
      if (existing.expiresAt <= nowMs) {
        throw new AgentConflictError("Proposal has expired.");
      }

      const original = AgentProposalPayloadSchema.safeParse(JSON.parse(existing.payloadJson));
      if (!original.success) throw new AgentValidationError("Stored proposal payload is invalid.");
      let finalPayload: AgentProposalPayload = original.data;
      if (input.editedPayload !== undefined) {
        const parsed = AgentProposalPayloadSchema.safeParse(input.editedPayload);
        if (!parsed.success) {
          throw new AgentValidationError(
            parsed.error.issues[0]?.message ?? "Invalid edited proposal payload."
          );
        }
        if (!isAllowedProposalReview(original.data, parsed.data)) {
          throw new AgentValidationError(
            "The review contains changes outside the original proposal."
          );
        }
        finalPayload = parsed.data;
      }

      // Security double-lock: an operation draft can NEVER escalate visibility
      if (
        finalPayload.proposalType === "operation.create_draft" &&
        finalPayload.visibility !== "private"
      ) {
        throw new AgentValidationError(
          "Agent operation drafts must always remain private."
        );
      }

      const claimed = await threadRepo.claimPendingProposalForExecution({
        userId: input.userId,
        proposalId: input.proposalId,
        nowMs,
        updatedPayloadJson: JSON.stringify(finalPayload),
      });

      if (!claimed) {
        throw new AgentConflictError(
          "Proposal was already executed, rejected, or expired."
        );
      }

      const execution = await workspace.executeProposal({
        userId: input.userId,
        timezone: input.timezone || "UTC",
        payload: finalPayload,
        automaticallyApply: input.automaticallyApply,
      });

      const actionLog = await threadRepo.createActionLog({
        proposalId: claimed.id,
        userId: input.userId,
        actionType: finalPayload.proposalType,
        beforeSnapshot: execution.beforeSnapshot,
        afterSnapshot: {
          ...execution.afterSnapshot,
          ...(input.automaticallyApply ? { automatic: true } : {}),
          ...(execution.createdEntityUrl
            ? { createdEntityUrl: execution.createdEntityUrl }
            : {}),
          ...(execution.affectedEntities?.length
            ? { affectedEntities: execution.affectedEntities }
            : {}),
        },
      });

      // Zero-token confirmation event appended to conversation history
      await threadRepo.appendMessage({
        threadId: claimed.threadId,
        userId: input.userId,
        role: "system",
        parts: [
          {
            type: "system_event",
            event: "proposal_executed",
            proposalId: claimed.id,
            actionLogId: actionLog.id,
            text: execution.summary,
          },
        ],
        status: "completed",
      });

      const indexEntity = this.indexEntity;
      if (indexEntity) {
        for (const item of execution.indexItems) {
          afterCommit(() => indexEntity.execute({
            operation: "upsert",
            userId: input.userId,
            entityType: item.entityType,
            entityId: item.entityId,
            title: item.title,
            content: item.content,
          }));
        }
      }

      return {
        proposalId: claimed.id,
        actionLogId: actionLog.id,
        status: "executed",
        summary: execution.summary,
        affectedDomains: [...execution.affectedDomains],
        ...(execution.createdEntityUrl
          ? { createdEntityUrl: execution.createdEntityUrl }
          : {}),
        ...(execution.affectedEntities?.length
          ? { affectedEntities: [...execution.affectedEntities] }
          : {}),
        undoExpiresAtMs: actionLog.createdAt + UNDO_WINDOW_MS,
      };
    });
  }

  async rejectProposal(input: {
    userId: string;
    proposalId: string;
  }): Promise<RejectProposalResponse> {
    return this.transactions.run(async ({ threadRepo }) => {
      const existing = await threadRepo.getProposalForUser(
        input.userId,
        input.proposalId
      );
      if (!existing) {
        throw new AgentNotFoundError("Proposal not found.");
      }
      if (existing.status !== "pending") {
        throw new AgentConflictError(
          `Proposal has already been ${existing.status}.`
        );
      }

      const rejected = await threadRepo.rejectProposal({
        userId: input.userId,
        proposalId: input.proposalId,
      });
      if (!rejected) {
        throw new AgentConflictError("Proposal could not be rejected.");
      }

      await threadRepo.appendMessage({
        threadId: rejected.threadId,
        userId: input.userId,
        role: "system",
        parts: [
          {
            type: "system_event",
            event: "proposal_rejected",
            proposalId: rejected.id,
            text: `Rejected proposal: ${rejected.summary}`,
          },
        ],
        status: "completed",
      });

      return {
        proposalId: rejected.id,
        status: "rejected",
      };
    });
  }

  async undoAction(input: {
    userId: string;
    timezone: string;
    actionLogId: string;
  }): Promise<UndoActionResponse> {
    return this.transactions.run(async ({ threadRepo, workspace, afterCommit }) => {
      const existing = await threadRepo.getActionLogForUser(
        input.userId,
        input.actionLogId
      );
      if (!existing) {
        throw new AgentNotFoundError("Action log not found.");
      }
      if (existing.undoneAt !== null) {
        throw new AgentConflictError("Action has already been undone.");
      }

      const nowMs = this.now();
      if (nowMs - existing.createdAt > UNDO_WINDOW_MS) {
        throw new AgentConflictError(
          "The 24-hour undo window for this action has expired."
        );
      }

      const claimed = await threadRepo.claimActionLogForUndo({
        userId: input.userId,
        actionLogId: input.actionLogId,
        nowMs,
        undoWindowMs: UNDO_WINDOW_MS,
      });
      if (!claimed) {
        throw new AgentConflictError(
          "Action was already undone or outside the 24-hour undo window."
        );
      }

      const beforeSnapshot = claimed.beforeSnapshotJson
        ? (JSON.parse(claimed.beforeSnapshotJson) as Record<string, unknown>)
        : {};
      const afterSnapshot = claimed.afterSnapshotJson
        ? (JSON.parse(claimed.afterSnapshotJson) as Record<string, unknown>)
        : {};

      const undone = await workspace.undoAction({
        userId: input.userId,
        timezone: input.timezone || "UTC",
        actionType: claimed.actionType,
        beforeSnapshot,
        afterSnapshot,
      });
      const indexEntity = this.indexEntity;
      if (indexEntity) {
        for (const item of undone.indexItems ?? []) {
          afterCommit(() => indexEntity.execute({ operation: "upsert", userId: input.userId, ...item }));
        }
        for (const item of undone.deletedIndexItems ?? []) {
          afterCommit(() => indexEntity.execute({ operation: "delete", userId: input.userId, ...item }));
        }
      }

      await threadRepo.markProposalUndone({
        userId: input.userId,
        proposalId: claimed.proposalId,
      });

      const proposal = await threadRepo.getProposalForUser(
        input.userId,
        claimed.proposalId
      );
      if (proposal) {
        await threadRepo.appendMessage({
          threadId: proposal.threadId,
          userId: input.userId,
          role: "system",
          parts: [
            {
              type: "system_event",
              event: "action_undone",
              proposalId: proposal.id,
              actionLogId: claimed.id,
              text: undone.summary,
            },
          ],
          status: "completed",
        });
      }

      return {
        actionLogId: claimed.id,
        proposalId: claimed.proposalId,
        status: "undone",
        summary: undone.summary,
        affectedDomains: [...undone.affectedDomains],
      };
    });
  }
}
