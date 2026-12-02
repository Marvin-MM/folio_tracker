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
import type { IndexEntityUseCase } from "../ports/inbound/index-entity-use-case";
import type { AgentThreadRepositoryPort } from "../ports/outbound/agent-thread-repository-port";
import type { WorkspaceGatewayPort } from "../ports/outbound/workspace-gateway-port";

export const UNDO_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface ProposalLifecycleServiceDeps {
  readonly threadRepo: AgentThreadRepositoryPort;
  readonly workspace: WorkspaceGatewayPort;
  readonly indexEntity?: IndexEntityUseCase;
  readonly now?: () => number;
}

export class ProposalLifecycleService {
  private readonly threadRepo: AgentThreadRepositoryPort;
  private readonly workspace: WorkspaceGatewayPort;
  private readonly indexEntity?: IndexEntityUseCase;
  private readonly now: () => number;

  constructor(deps: ProposalLifecycleServiceDeps) {
    this.threadRepo = deps.threadRepo;
    this.workspace = deps.workspace;
    this.indexEntity = deps.indexEntity;
    this.now = deps.now ?? Date.now;
  }

  /**
   * Deterministically executes a pending proposal with optional user inline
   * edits from the Generative UI card:
   * 1. Validates ownership & re-validates edited payload strictly via Zod.
   * 2. Atomically claims `WHERE id = ? AND user_id = ? AND status = 'pending' AND expires_at > ? RETURNING *`
   *    so concurrent double-clicks or `Promise.all` calls execute strictly ONCE.
   * 3. Runs exact `@repo/core` ACID service mutations + writes `agent_action_logs`
   *    with `beforeSnapshotJson` / `afterSnapshotJson`.
   * 4. Triggers fire-and-forget VPS ONNX embedding re-indexing.
   * 5. Appends a zero-token `system_event` confirmation message to the thread.
   */
  async executeProposal(input: {
    userId: string;
    timezone: string;
    proposalId: string;
    editedPayload?: unknown;
  }): Promise<ExecuteProposalResponse> {
    const existing = await this.threadRepo.getProposalForUser(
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

    let finalPayload: AgentProposalPayload;
    if (input.editedPayload !== undefined) {
      const parsed = AgentProposalPayloadSchema.safeParse(input.editedPayload);
      if (!parsed.success) {
        throw new AgentValidationError(
          parsed.error.issues[0]?.message ?? "Invalid edited proposal payload."
        );
      }
      if (parsed.data.proposalType !== existing.proposalType) {
        throw new AgentValidationError(
          "Edited payload cannot change proposal type."
        );
      }
      finalPayload = parsed.data;
    } else {
      const parsed = AgentProposalPayloadSchema.safeParse(
        JSON.parse(existing.payloadJson)
      );
      if (!parsed.success) {
        throw new AgentValidationError("Stored proposal payload is invalid.");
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

    const claimed = await this.threadRepo.claimPendingProposalForExecution({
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

    try {
      const execution = await this.workspace.executeProposal({
        userId: input.userId,
        timezone: input.timezone || "UTC",
        payload: finalPayload,
      });

      const actionLog = await this.threadRepo.createActionLog({
        proposalId: claimed.id,
        userId: input.userId,
        actionType: finalPayload.proposalType,
        beforeSnapshot: execution.beforeSnapshot,
        afterSnapshot: {
          ...execution.afterSnapshot,
          ...(execution.createdEntityUrl
            ? { createdEntityUrl: execution.createdEntityUrl }
            : {}),
        },
      });

      // Zero-token confirmation event appended to conversation history
      await this.threadRepo.appendMessage({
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

      // Fire-and-forget VPS ONNX embedding re-index for created/updated entities
      if (this.indexEntity && execution.indexItems.length > 0) {
        for (const item of execution.indexItems) {
          void this.indexEntity
            .execute({
              operation: "upsert",
              userId: input.userId,
              entityType: item.entityType,
              entityId: item.entityId,
              title: item.title,
              content: item.content,
            })
            .catch(() => {});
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
        undoExpiresAtMs: actionLog.createdAt + UNDO_WINDOW_MS,
      };
    } catch (error) {
      await this.threadRepo
        .revertClaimedProposalToPending({
          userId: input.userId,
          proposalId: claimed.id,
        })
        .catch(() => {});
      throw error;
    }
  }

  async rejectProposal(input: {
    userId: string;
    proposalId: string;
  }): Promise<RejectProposalResponse> {
    const existing = await this.threadRepo.getProposalForUser(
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

    const rejected = await this.threadRepo.rejectProposal({
      userId: input.userId,
      proposalId: input.proposalId,
    });
    if (!rejected) {
      throw new AgentConflictError("Proposal could not be rejected.");
    }

    await this.threadRepo.appendMessage({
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
  }

  async undoAction(input: {
    userId: string;
    timezone: string;
    actionLogId: string;
  }): Promise<UndoActionResponse> {
    const existing = await this.threadRepo.getActionLogForUser(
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

    const claimed = await this.threadRepo.claimActionLogForUndo({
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

    try {
      const beforeSnapshot = claimed.beforeSnapshotJson
        ? (JSON.parse(claimed.beforeSnapshotJson) as Record<string, unknown>)
        : {};
      const afterSnapshot = claimed.afterSnapshotJson
        ? (JSON.parse(claimed.afterSnapshotJson) as Record<string, unknown>)
        : {};

      const undone = await this.workspace.undoAction({
        userId: input.userId,
        timezone: input.timezone || "UTC",
        actionType: claimed.actionType,
        beforeSnapshot,
        afterSnapshot,
      });

      await this.threadRepo.markProposalUndone({
        userId: input.userId,
        proposalId: claimed.proposalId,
      });

      const proposal = await this.threadRepo.getProposalForUser(
        input.userId,
        claimed.proposalId
      );
      if (proposal) {
        await this.threadRepo.appendMessage({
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
    } catch (error) {
      await this.threadRepo
        .revertClaimedActionLogUndo({
          userId: input.userId,
          actionLogId: claimed.id,
        })
        .catch(() => {});
      throw error;
    }
  }
}
