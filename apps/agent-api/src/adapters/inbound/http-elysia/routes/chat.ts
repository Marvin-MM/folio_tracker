import { createUIMessageStreamResponse, type UIMessageChunk } from "ai";
import { Elysia } from "elysia";
import {
  AgentChatRequestSchema,
  AgentPreferencesSchema,
  ExecuteProposalRequestSchema,
} from "@repo/contracts";
import type { TokenVerifierPort } from "../../../../application/ports/outbound/token-verifier-port";
import type { ProposalLifecycleService } from "../../../../application/services/proposal-lifecycle-service";
import type { RunAgentTurnUseCase } from "../../../../application/services/run-agent-turn-use-case";
import type { ThreadService } from "../../../../application/services/thread-service";
import { AgentDomainError, AgentValidationError } from "../../../../domain/errors/agent-errors";
import { createAuthPlugin } from "../auth-plugin";

export interface ChatRoutesDeps {
  readonly tokenVerifier: TokenVerifierPort;
  readonly runAgentTurn: RunAgentTurnUseCase;
  readonly proposals: ProposalLifecycleService;
  readonly threads: ThreadService;
  readonly saveAssistantAutoApply?: (userId: string, checked: boolean) => Promise<boolean>;
}

export function createChatRoutes(deps: ChatRoutesDeps) {
  return new Elysia({ name: "agent-chat-routes" })
    .use(createAuthPlugin(deps.tokenVerifier))
    .get("/v1/preferences", ({ verifiedUser, set }) => {
      set.headers["cache-control"] = "private, no-store";
      return { ok: true, data: { assistantAutoApply: verifiedUser.assistantAutoApply ?? false } };
    })
    .post("/v1/preferences", async ({ body, verifiedUser, set }) => {
      set.headers["cache-control"] = "private, no-store";
      if (!deps.saveAssistantAutoApply) {
        throw new AgentDomainError("PREFERENCES_UNAVAILABLE", "Assistant preferences are temporarily unavailable.", 503);
      }
      const parsed = AgentPreferencesSchema.safeParse(body);
      if (!parsed.success) throw new AgentValidationError("Choose whether to enable Auto apply.");
      const assistantAutoApply = await deps.saveAssistantAutoApply(verifiedUser.userId, parsed.data.assistantAutoApply);
      return { ok: true, data: { assistantAutoApply } };
    })
    .post("/v1/chat", async ({ body, verifiedUser, request }) => {
      const parsed = AgentChatRequestSchema.safeParse(body);
      if (!parsed.success) {
        throw new AgentValidationError(
          parsed.error.issues[0]?.message ?? "Invalid chat request payload."
        );
      }

      const { threadId, uiChunkStream } = await deps.runAgentTurn.execute({
        userId: verifiedUser.userId,
        userTimezone: verifiedUser.timezone,
        request: {
          ...parsed.data,
          approvalMode: verifiedUser.assistantAutoApply && parsed.data.approvalMode !== "review" ? "auto" : "review",
        },
        abortSignal: request.signal,
      });

      return createUIMessageStreamResponse({
        stream: uiChunkStream as ReadableStream<UIMessageChunk>,
        keepAliveMs: 15_000,
        headers: {
          "cache-control": "private, no-store, no-transform",
          "x-accel-buffering": "no",
          "x-agent-thread-id": threadId,
        },
      });
    })
    .get("/v1/threads", async ({ verifiedUser, set }) => {
      set.headers["cache-control"] = "private, no-store";
      const threads = await deps.threads.listThreads(verifiedUser.userId);
      return { ok: true, data: { threads } };
    })
    .get("/v1/threads/:threadId", async ({ params, verifiedUser, set }) => {
      set.headers["cache-control"] = "private, no-store";
      const detail = await deps.threads.getThreadDetail(
        verifiedUser.userId,
        params.threadId
      );
      return { ok: true, data: detail };
    })
    .delete("/v1/threads/:threadId", async ({ params, verifiedUser, set }) => {
      set.headers["cache-control"] = "private, no-store";
      await deps.threads.deleteThread(verifiedUser.userId, params.threadId);
      return { ok: true, data: { deleted: true, threadId: params.threadId } };
    })
    .post(
      "/v1/proposals/:proposalId/execute",
      async ({ params, body, verifiedUser, set }) => {
        set.headers["cache-control"] = "private, no-store";
        const parsed = ExecuteProposalRequestSchema.safeParse(body ?? {});
        if (!parsed.success) {
          throw new AgentValidationError(
            parsed.error.issues[0]?.message ??
              "Invalid proposal execution payload."
          );
        }

        const result = await deps.proposals.executeProposal({
          userId: verifiedUser.userId,
          timezone: verifiedUser.timezone,
          proposalId: params.proposalId,
          editedPayload: parsed.data.editedPayload,
        });

        return { ok: true, data: result };
      }
    )
    .post(
      "/v1/proposals/:proposalId/reject",
      async ({ params, verifiedUser, set }) => {
        set.headers["cache-control"] = "private, no-store";
        const result = await deps.proposals.rejectProposal({
          userId: verifiedUser.userId,
          proposalId: params.proposalId,
        });
        return { ok: true, data: result };
      }
    )
    .post(
      "/v1/actions/:actionLogId/undo",
      async ({ params, verifiedUser, set }) => {
        set.headers["cache-control"] = "private, no-store";
        const result = await deps.proposals.undoAction({
          userId: verifiedUser.userId,
          timezone: verifiedUser.timezone,
          actionLogId: params.actionLogId,
        });
        return { ok: true, data: result };
      }
    );
}
