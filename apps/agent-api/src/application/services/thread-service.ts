import type {
  AgentThreadDetail,
  AgentThreadSummary,
} from "@repo/contracts";
import { AgentNotFoundError } from "../../domain/errors/agent-errors";
import type { AgentThreadRepositoryPort } from "../ports/outbound/agent-thread-repository-port";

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
      this.threadRepo.listMessagesForThread(userId, threadId, 120),
      this.threadRepo.listProposalsForThread(userId, threadId),
    ]);

    return {
      thread: {
        id: thread.id,
        title: thread.title,
        lastRoute: thread.lastRoute,
        createdAt: thread.createdAt,
        updatedAt: thread.updatedAt,
      },
      messages: messages.map((m) => {
        let parts: Record<string, unknown>[] = [];
        try {
          const parsed = JSON.parse(m.partsJson) as unknown;
          if (Array.isArray(parsed)) {
            parts = parsed as Record<string, unknown>[];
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
      }),
      proposals: proposals.map((p) => {
        let createdEntityUrl: string | null = null;
        if (p.actionLog?.afterSnapshotJson) {
          try {
            const after = JSON.parse(p.actionLog.afterSnapshotJson) as Record<
              string,
              unknown
            >;
            if (typeof after.createdEntityUrl === "string") {
              createdEntityUrl = after.createdEntityUrl;
            }
          } catch {
            // ignore
          }
        }
        return {
          id: p.id,
          proposalType: p.proposalType,
          summary: p.summary,
          status: p.status,
          expiresAt: p.expiresAt,
          executedAt: p.executedAt,
          actionLogId: p.actionLog?.id ?? null,
          undoneAt: p.actionLog?.undoneAt ?? null,
          createdEntityUrl,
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
