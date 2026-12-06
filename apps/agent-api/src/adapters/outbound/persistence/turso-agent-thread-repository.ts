import { and, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import type { AgentProposalPayload } from "@repo/contracts";
import { db, type AppDatabase } from "@repo/db";
import {
  agentActionLogs,
  agentMessages,
  agentProposals,
  agentThreads,
  DEFAULT_AGENT_PROPOSAL_TTL_MS,
} from "@repo/db/schema";
import type {
  ActionLogEntity,
  AgentThreadRepositoryPort,
  ProposalEntity,
  ThreadEntity,
  ThreadMessageEntity,
} from "../../../application/ports/outbound/agent-thread-repository-port";

export class TursoAgentThreadRepository implements AgentThreadRepositoryPort {
  private readonly database: AppDatabase;

  constructor(database: AppDatabase = db) {
    this.database = database;
  }

  async createThread(input: {
    userId: string;
    title: string;
    lastRoute?: string | null;
  }): Promise<ThreadEntity> {
    const now = Date.now();
    const [created] = await this.database
      .insert(agentThreads)
      .values({
        userId: input.userId,
        title: input.title.trim().slice(0, 120) || "New conversation",
        lastRoute: input.lastRoute ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    if (!created) {
      throw new Error("Failed to create agent thread.");
    }
    return created;
  }

  async getThreadForUser(
    userId: string,
    threadId: string
  ): Promise<ThreadEntity | null> {
    const [row] = await this.database
      .select()
      .from(agentThreads)
      .where(
        and(eq(agentThreads.id, threadId), eq(agentThreads.userId, userId))
      )
      .limit(1);
    return row ?? null;
  }

  async listThreadsForUser(
    userId: string,
    limit = 30
  ): Promise<ThreadEntity[]> {
    return this.database
      .select()
      .from(agentThreads)
      .where(eq(agentThreads.userId, userId))
      .orderBy(desc(agentThreads.updatedAt))
      .limit(limit);
  }

  async updateThreadMetadata(input: {
    userId: string;
    threadId: string;
    title?: string;
    lastRoute?: string | null;
    rollingSummary?: string | null;
    compactedUpToMessageId?: string | null;
  }): Promise<void> {
    const patch: Record<string, unknown> = {
      updatedAt: sql`max(${agentThreads.updatedAt}, ${Date.now()})`,
    };
    if (input.title !== undefined) {
      patch.title = input.title.trim().slice(0, 120);
    }
    if (input.lastRoute !== undefined) {
      patch.lastRoute = input.lastRoute;
    }
    if (input.rollingSummary !== undefined) {
      patch.rollingSummary = input.rollingSummary;
    }
    if (input.compactedUpToMessageId !== undefined) {
      patch.compactedUpToMessageId = input.compactedUpToMessageId;
    }

    await this.database
      .update(agentThreads)
      .set(patch)
      .where(
        and(
          eq(agentThreads.id, input.threadId),
          eq(agentThreads.userId, input.userId)
        )
      );
  }

  async deleteThreadForUser(
    userId: string,
    threadId: string
  ): Promise<boolean> {
    const deleted = await this.database
      .delete(agentThreads)
      .where(
        and(eq(agentThreads.id, threadId), eq(agentThreads.userId, userId))
      )
      .returning({ id: agentThreads.id });
    return deleted.length > 0;
  }

  async appendMessage(input: {
    threadId: string;
    userId: string;
    role: "user" | "assistant" | "system" | "tool";
    parts: readonly Record<string, unknown>[];
    modelUsed?: string | null;
    providerUsed?: string | null;
    inputTokens?: number | null;
    outputTokens?: number | null;
    status?: "streaming" | "completed" | "aborted" | "failed";
  }): Promise<ThreadMessageEntity> {
    const now = Date.now();
    const [created] = await this.database
      .insert(agentMessages)
      .values({
        threadId: input.threadId,
        userId: input.userId,
        role: input.role,
        partsJson: JSON.stringify(input.parts),
        modelUsed: input.modelUsed ?? null,
        providerUsed: input.providerUsed ?? null,
        inputTokens: input.inputTokens ?? null,
        outputTokens: input.outputTokens ?? null,
        status: input.status ?? "completed",
        // Assign order in the insert so concurrent writers cannot share a timestamp.
        createdAt: sql`max(${now}, coalesce((
          select ${agentMessages.createdAt} + 1 from ${agentMessages}
          where ${agentMessages.threadId} = ${input.threadId}
          order by ${agentMessages.createdAt} desc limit 1
        ), ${now}))`,
      })
      .returning();

    if (!created) {
      throw new Error("Failed to persist agent message.");
    }

    await this.database
      .update(agentThreads)
      .set({ updatedAt: sql`max(${agentThreads.updatedAt}, ${now})` })
      .where(
        and(
          eq(agentThreads.id, input.threadId),
          eq(agentThreads.userId, input.userId)
        )
      );

    return created;
  }

  async listMessagesForThread(
    userId: string,
    threadId: string,
    limit = 100
  ): Promise<ThreadMessageEntity[]> {
    return this.database
      .select()
      .from(agentMessages)
      .where(
        and(
          eq(agentMessages.threadId, threadId),
          eq(agentMessages.userId, userId)
        )
      )
      .orderBy(desc(agentMessages.createdAt), desc(agentMessages.id))
      .limit(limit)
      .then((rows) => rows.reverse());
  }

  async completeUiToolMessage(input: {
    userId: string;
    threadId: string;
    messageId: string;
    previousPartsJson: string;
    parts: readonly Record<string, unknown>[];
  }): Promise<boolean> {
    const rows = await this.database.update(agentMessages)
      .set({ partsJson: JSON.stringify(input.parts) })
      .where(and(
        eq(agentMessages.id, input.messageId),
        eq(agentMessages.threadId, input.threadId),
        eq(agentMessages.userId, input.userId),
        eq(agentMessages.partsJson, input.previousPartsJson),
      ))
      .returning({ id: agentMessages.id });
    return rows.length === 1;
  }

  async deleteMessageForUser(input: {
    userId: string;
    threadId: string;
    messageId: string;
  }): Promise<boolean> {
    const deleted = await this.database
      .delete(agentMessages)
      .where(
        and(
          eq(agentMessages.id, input.messageId),
          eq(agentMessages.threadId, input.threadId),
          eq(agentMessages.userId, input.userId)
        )
      )
      .returning({ id: agentMessages.id });
    return deleted.length > 0;
  }

  async createProposal(input: {
    threadId: string;
    userId: string;
    summary: string;
    payload: AgentProposalPayload;
    ttlMs?: number;
  }): Promise<ProposalEntity> {
    const now = Date.now();
    const ttlMs = input.ttlMs ?? DEFAULT_AGENT_PROPOSAL_TTL_MS;
    const [created] = await this.database
      .insert(agentProposals)
      .values({
        threadId: input.threadId,
        userId: input.userId,
        proposalType: input.payload.proposalType,
        summary: input.summary.trim().slice(0, 300),
        payloadJson: JSON.stringify(input.payload),
        status: "pending",
        expiresAt: now + ttlMs,
        createdAt: now,
      })
      .returning();

    if (!created) {
      throw new Error("Failed to persist agent proposal.");
    }
    return created;
  }

  async getProposalForUser(
    userId: string,
    proposalId: string
  ): Promise<ProposalEntity | null> {
    const [row] = await this.database
      .select()
      .from(agentProposals)
      .where(
        and(
          eq(agentProposals.id, proposalId),
          eq(agentProposals.userId, userId)
        )
      )
      .limit(1);
    return row ?? null;
  }

  async listProposalsForThread(
    userId: string,
    threadId: string
  ): Promise<Array<ProposalEntity & { actionLog: ActionLogEntity | null }>> {
    const proposals = await this.database
      .select()
      .from(agentProposals)
      .where(
        and(
          eq(agentProposals.threadId, threadId),
          eq(agentProposals.userId, userId)
        )
      )
      // Keep the history read and action-log lookup bounded for long-lived threads.
      .orderBy(desc(agentProposals.createdAt), desc(agentProposals.id))
      .limit(150);

    if (proposals.length === 0) return [];

    const logs = await this.database
      .select()
      .from(agentActionLogs)
      .where(and(eq(agentActionLogs.userId, userId), inArray(agentActionLogs.proposalId, proposals.map((p) => p.id))))
      .orderBy(desc(agentActionLogs.createdAt));

    const logByProposalId = new Map<string, ActionLogEntity>();
    for (const log of logs) {
      if (!logByProposalId.has(log.proposalId)) {
        logByProposalId.set(log.proposalId, log);
      }
    }

    return proposals.reverse().map((p) => ({
      ...p,
      actionLog: logByProposalId.get(p.id) ?? null,
    }));
  }

  async claimPendingProposalForExecution(input: {
    userId: string;
    proposalId: string;
    nowMs: number;
    updatedPayloadJson?: string;
  }): Promise<ProposalEntity | null> {
    const [claimed] = await this.database
      .update(agentProposals)
      .set({
        status: "executed",
        executedAt: input.nowMs,
        ...(input.updatedPayloadJson !== undefined
          ? { payloadJson: input.updatedPayloadJson }
          : {}),
      })
      .where(
        and(
          eq(agentProposals.id, input.proposalId),
          eq(agentProposals.userId, input.userId),
          eq(agentProposals.status, "pending"),
          gt(agentProposals.expiresAt, input.nowMs)
        )
      )
      .returning();

    return claimed ?? null;
  }

  async rejectProposal(input: {
    userId: string;
    proposalId: string;
  }): Promise<ProposalEntity | null> {
    const [updated] = await this.database
      .update(agentProposals)
      .set({ status: "rejected" })
      .where(
        and(
          eq(agentProposals.id, input.proposalId),
          eq(agentProposals.userId, input.userId),
          eq(agentProposals.status, "pending")
        )
      )
      .returning();

    return updated ?? null;
  }

  async markProposalUndone(input: {
    userId: string;
    proposalId: string;
  }): Promise<void> {
    await this.database
      .update(agentProposals)
      .set({ status: "undone" })
      .where(
        and(
          eq(agentProposals.id, input.proposalId),
          eq(agentProposals.userId, input.userId)
        )
      );
  }

  async createActionLog(input: {
    proposalId: string;
    userId: string;
    actionType: string;
    beforeSnapshot: unknown;
    afterSnapshot: unknown;
  }): Promise<ActionLogEntity> {
    const [created] = await this.database
      .insert(agentActionLogs)
      .values({
        proposalId: input.proposalId,
        userId: input.userId,
        actionType: input.actionType,
        beforeSnapshotJson: JSON.stringify(input.beforeSnapshot),
        afterSnapshotJson: JSON.stringify(input.afterSnapshot),
        createdAt: Date.now(),
      })
      .returning();

    if (!created) {
      throw new Error("Failed to persist agent action log.");
    }
    return created;
  }

  async getActionLogForUser(
    userId: string,
    actionLogId: string
  ): Promise<ActionLogEntity | null> {
    const [row] = await this.database
      .select()
      .from(agentActionLogs)
      .where(
        and(
          eq(agentActionLogs.id, actionLogId),
          eq(agentActionLogs.userId, userId)
        )
      )
      .limit(1);
    return row ?? null;
  }

  async claimActionLogForUndo(input: {
    userId: string;
    actionLogId: string;
    nowMs: number;
    undoWindowMs: number;
  }): Promise<ActionLogEntity | null> {
    const cutoffMs = input.nowMs - input.undoWindowMs;
    const [claimed] = await this.database
      .update(agentActionLogs)
      .set({ undoneAt: input.nowMs })
      .where(
        and(
          eq(agentActionLogs.id, input.actionLogId),
          eq(agentActionLogs.userId, input.userId),
          isNull(agentActionLogs.undoneAt),
          gt(agentActionLogs.createdAt, cutoffMs)
        )
      )
      .returning();

    return claimed ?? null;
  }

}
