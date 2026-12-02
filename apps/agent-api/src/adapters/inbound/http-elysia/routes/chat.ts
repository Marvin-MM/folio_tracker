import { createUIMessageStreamResponse, type UIMessageChunk } from "ai";
import { Elysia } from "elysia";
import {
  AgentChatRequestSchema,
  ExecuteProposalRequestSchema,
} from "@repo/contracts";
import type { TokenVerifierPort } from "../../../../application/ports/outbound/token-verifier-port";
import type { ProposalLifecycleService } from "../../../../application/services/proposal-lifecycle-service";
import type { RunAgentTurnUseCase } from "../../../../application/services/run-agent-turn-use-case";
import type { ThreadService } from "../../../../application/services/thread-service";
import { AgentValidationError } from "../../../../domain/errors/agent-errors";
import { createAuthPlugin } from "../auth-plugin";

export interface ChatRoutesDeps {
  readonly tokenVerifier: TokenVerifierPort;
  readonly runAgentTurn: RunAgentTurnUseCase;
  readonly proposals: ProposalLifecycleService;
  readonly threads: ThreadService;
}

export function createChatRoutes(deps: ChatRoutesDeps) {
  return new Elysia({ name: "agent-chat-routes" })
    .use(createAuthPlugin(deps.tokenVerifier))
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
        request: parsed.data,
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
