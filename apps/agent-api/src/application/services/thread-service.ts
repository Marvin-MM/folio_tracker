import {
  AgentProposalPayloadSchema,
  type AgentThreadDetail,
  type AgentThreadSummary,
} from "@repo/contracts";
import { AgentNotFoundError } from "../../domain/errors/agent-errors";
import type { AgentThreadRepositoryPort } from "../ports/outbound/agent-thread-repository-port";
import { UNDO_WINDOW_MS } from "./proposal-lifecycle-service";

const MESSAGE_HISTORY_LIMIT = 120;

export class ThreadService {
  private readonly threadRepo: AgentThreadRepositoryPort;

  constructor(threadRepo: AgentThreadRepositoryPort) {
    this.threadRepo = threadRepo;
  }

  async listThreads(userId: string): Promise<AgentThreadSummary[]> {
    const rows = await this.threadRepo.listThreadsForUser(userId, 30);
    return rows.map((t) => ({
      id: t.id,
      title: t.title,
      lastRoute: t.lastRoute,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    }));
  }

  async getThreadDetail(
    userId: string,
    threadId: string
  ): Promise<AgentThreadDetail> {
    const thread = await this.threadRepo.getThreadForUser(userId, threadId);
    if (!thread) {
      throw new AgentNotFoundError("Conversation thread not found.");
    }

    const [messages, proposals] = await Promise.all([
      this.threadRepo.listMessagesForThread(userId, threadId, MESSAGE_HISTORY_LIMIT),
      this.threadRepo.listProposalsForThread(userId, threadId),
    ]);

    const now = Date.now();
    const appliedPayloads = new Map(proposals.filter(({ actionLog }) => actionLog)
      .map(({ id, payloadJson }) => [id, payloadJson]));
    const outcomeSummaries = new Map<string, string>();
    const representedProposals = new Set<string>();
    const threadMessages = messages.map((m) => {
      let parts: Record<string, unknown>[] = [];
      try {
        const parsed: unknown = JSON.parse(m.partsJson);
        if (Array.isArray(parsed)) {
          parts = parsed.map((part) => {
            // Messages are in order, so an Undo replaces the text of the change it reverted.
            if (m.role === "system" && (part?.event === "proposal_executed" || part?.event === "action_undone") &&
              typeof part.proposalId === "string" && typeof part.text === "string") {
              outcomeSummaries.set(part.proposalId, part.text);
            }
            const output = part?.output;
            if (m.role === "assistant" && typeof output?.proposalId === "string") {
              representedProposals.add(output.proposalId);
            }
            const approved = m.role === "assistant" && appliedPayloads.get(output?.proposalId);
            if (!approved) return part;
            const payload = AgentProposalPayloadSchema.safeParse(JSON.parse(approved));
            return payload.success ? { ...part, output: { ...output, payload: payload.data } } : part;
          });
        }
      } catch {
        parts = [];
      }
      return {
        id: m.id,
        role: m.role,
        parts,
        modelUsed: m.modelUsed,
        providerUsed: m.providerUsed,
        status: m.status,
        createdAt: m.createdAt,
      };
    });
    const oldestMessage = messages.length === MESSAGE_HISTORY_LIMIT ? messages[0]?.createdAt ?? 0 : 0;
    for (const proposal of proposals) {
      if (representedProposals.has(proposal.id) || proposal.createdAt < oldestMessage ||
        !((proposal.status === "pending" && proposal.expiresAt > now) ||
          (proposal.status === "executed" && proposal.actionLog && proposal.actionLog.createdAt + UNDO_WINDOW_MS > now))) continue;
      // A disconnected stream can commit a proposal before its tool result reaches history.
      try {
        const payload = AgentProposalPayloadSchema.safeParse(JSON.parse(proposal.payloadJson));
        if (!payload.success) continue;
        threadMessages.push({
          id: `recovered-${proposal.id}`,
          role: "assistant",
          parts: [{
            type: "tool-workspaceProposal", toolCallId: proposal.id, state: "output-available",
            output: {
              proposalId: proposal.id, threadId, proposalType: proposal.proposalType,
              status: proposal.status, summary: proposal.summary, expiresAtMs: proposal.expiresAt,
              payload: payload.data,
            },
          }],
          modelUsed: null,
          providerUsed: null,
          status: "completed",
          createdAt: proposal.createdAt,
        });
      } catch {
        continue;
      }
    }
    threadMessages.sort((a, b) => a.createdAt - b.createdAt);
    return {
      thread: {
        id: thread.id,
        title: thread.title,
        lastRoute: thread.lastRoute,
        createdAt: thread.createdAt,
        updatedAt: thread.updatedAt,
      },
      messages: threadMessages,
      proposals: proposals.map((p) => {
        let createdEntityUrl: string | null = null;
        let automatic: boolean | undefined;
        if (p.actionLog?.afterSnapshotJson) {
          try {
            const after = JSON.parse(p.actionLog.afterSnapshotJson) as Record<
              string,
              unknown
            >;
            if (typeof after.createdEntityUrl === "string") {
              createdEntityUrl = after.createdEntityUrl;
            }
            if (after.automatic === true) automatic = true;
          } catch {
            // ignore
          }
        }
        return {
          id: p.id,
          proposalType: p.proposalType,
          summary: outcomeSummaries.get(p.id) ?? p.summary,
          status: p.status === "pending" && p.expiresAt <= now ? "expired" : p.status,
          expiresAt: p.expiresAt,
          executedAt: p.executedAt,
          actionLogId: p.actionLog && p.actionLog.createdAt + UNDO_WINDOW_MS > now ? p.actionLog.id : null,
          undoneAt: p.actionLog?.undoneAt ?? null,
          createdEntityUrl,
          automatic,
        };
      }),
    };
  }

  async deleteThread(userId: string, threadId: string): Promise<void> {
    const deleted = await this.threadRepo.deleteThreadForUser(userId, threadId);
    if (!deleted) {
      throw new AgentNotFoundError("Conversation thread not found.");
    }
  }
}
