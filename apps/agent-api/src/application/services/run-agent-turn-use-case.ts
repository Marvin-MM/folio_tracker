import type {
  AgentChatRequest,
  ObservedUiChange,
  PageContext,
} from "@repo/contracts";
import { AgentNotFoundError } from "../../domain/errors/agent-errors";
import { wrapUntrustedData } from "../../domain/policies/prompt-guard-policy";
import {
  buildFullAgentInstructions,
  estimateTokenCountFromText,
  estimateToolDefinitionsTokens,
  isCollaboratorAuthoredView,
  selectTaskProfile,
} from "../../domain/policies/prompt-policy";
import type { AiRegistryPort } from "../ports/outbound/ai-registry-port";
import type { AgentThreadRepositoryPort } from "../ports/outbound/agent-thread-repository-port";
import type { LlmGatewayPort } from "../ports/outbound/llm-gateway-port";
import type { PromptGuardPort } from "../ports/outbound/prompt-guard-port";
import type { QuotaPort } from "../ports/outbound/quota-port";
import type { WorkspaceToolFactoryPort } from "../ports/outbound/workspace-gateway-port";
import type { ContextCompactorService } from "./context-compactor-service";

export type UiToModelMessageConverter = (
  uiMessages: readonly Record<string, unknown>[]
) => Promise<readonly unknown[]>;

export interface RunAgentTurnInput {
  readonly userId: string;
  readonly userTimezone: string;
  readonly request: AgentChatRequest;
  readonly abortSignal?: AbortSignal;
}

export interface RunAgentTurnOutput {
  readonly threadId: string;
  readonly uiChunkStream: ReadableStream<unknown>;
}

export interface RunAgentTurnUseCaseDeps {
  readonly threadRepo: AgentThreadRepositoryPort;
  readonly aiRegistry: AiRegistryPort;
  readonly quota: QuotaPort;
  readonly llmGateway: LlmGatewayPort;
  readonly promptGuard: PromptGuardPort;
  readonly toolFactory: WorkspaceToolFactoryPort;
  readonly compactor: ContextCompactorService;
  readonly convertMessages: UiToModelMessageConverter;
}

function extractMessageText(message: Record<string, unknown>): string {
  const parts = message.parts;
  if (Array.isArray(parts)) {
    const texts: string[] = [];
    for (const part of parts) {
      if (
        part &&
        typeof part === "object" &&
        (part as Record<string, unknown>).type === "text" &&
        typeof (part as Record<string, unknown>).text === "string"
      ) {
        texts.push(String((part as Record<string, unknown>).text));
      }
    }
    if (texts.length > 0) return texts.join("\n").trim();
  }
  if (typeof message.content === "string") {
    return message.content.trim();
  }
  return "";
}

function isClientToolContinuation(
  messages: readonly Record<string, unknown>[]
): boolean {
  const last = messages[messages.length - 1];
  if (!last || last.role !== "assistant") {
    return false;
  }
  const parts = last.parts;
  if (!Array.isArray(parts)) return false;
  return parts.some((part) => {
    if (!part || typeof part !== "object") return false;
    const rec = part as Record<string, unknown>;
    return (
      typeof rec.type === "string" &&
      (rec.type === "tool-ui_snapshot" ||
        rec.type === "tool-ui_query" ||
        rec.type === "tool-ui_act") &&
      rec.state === "output-available"
    );
  });
}

function deriveThreadTitle(text: string, pageContext?: PageContext): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length > 0) {
    return cleaned.length > 64 ? `${cleaned.slice(0, 61)}...` : cleaned;
  }
  if (pageContext?.viewKind) {
    return `Workspace · ${pageContext.viewKind}`;
  }
  return "New conversation";
}

export class RunAgentTurnUseCase {
  private readonly deps: RunAgentTurnUseCaseDeps;

  constructor(deps: RunAgentTurnUseCaseDeps) {
    this.deps = deps;
  }

  async execute(input: RunAgentTurnInput): Promise<RunAgentTurnOutput> {
    const { userId, request, abortSignal } = input;
    const timezone = request.timezone || input.userTimezone || "UTC";
    const nowLocalIso = request.clientNowIso || new Date().toISOString();
    const isContinuation = isClientToolContinuation(request.messages);

    // 1. Resolve or create thread owned strictly by verified `userId`
    let thread = request.threadId
      ? await this.deps.threadRepo.getThreadForUser(userId, request.threadId)
      : null;

    if (request.threadId && !thread) {
      throw new AgentNotFoundError("Conversation thread not found.");
    }

    const lastUserMessage = [...request.messages]
      .reverse()
      .find((m) => m.role === "user");
    const lastUserText = lastUserMessage
      ? extractMessageText(lastUserMessage)
      : "";

    if (!thread) {
      thread = await this.deps.threadRepo.createThread({
        userId,
        title: deriveThreadTitle(lastUserText, request.pageContext),
        lastRoute: request.pageContext?.route ?? null,
      });
    } else if (request.pageContext?.route) {
      await this.deps.threadRepo.updateThreadMetadata({
        userId,
        threadId: thread.id,
        lastRoute: request.pageContext.route,
      });
    }

    // 2. Fair-usage turn quota (charge ONLY on fresh user turns, not automatic client-tool continuations)
    const registrySnapshot = await this.deps.aiRegistry.getSnapshot();
    if (!isContinuation) {
      await this.deps.quota.consumeOrThrow({
        userId,
        bucket: "standard_turn",
        limit: registrySnapshot.quotaPolicy.dailyStandardTurns,
      });
    }

    // 3. Persist new user message if this is a fresh user turn
    if (!isContinuation && lastUserMessage) {
      const parts = Array.isArray(lastUserMessage.parts)
        ? (lastUserMessage.parts as Record<string, unknown>[])
        : [{ type: "text", text: lastUserText }];
      await this.deps.threadRepo.appendMessage({
        threadId: thread.id,
        userId,
        role: "user",
        parts,
        status: "completed",
      });
    }

    // 4. Context compaction whenever thread > 16 uncompacted messages
    const persistedMessages = await this.deps.threadRepo.listMessagesForThread(
      userId,
      thread.id,
      120
    );
    const { rollingSummary } = await this.deps.compactor.compactIfNeeded({
      userId,
      thread,
      messages: persistedMessages,
      abortSignal,
    });

    // 5. Screen client-returned UI snapshot/query outputs on collaborator-authored pages
    const sanitizedUiMessages = await this.sanitizeClientToolOutputs(
      request.messages,
      request.pageContext,
      abortSignal
    );

    // Keep recent window of messages when rollingSummary exists
    const windowedMessages =
      rollingSummary && sanitizedUiMessages.length > 12
        ? sanitizedUiMessages.slice(-12)
        : sanitizedUiMessages;

    const modelMessages = await this.deps.convertMessages(windowedMessages);

    // 6. Create closure-bound Dual Tool-Plane first so tool-schema tokens are counted accurately
    const tools = this.deps.toolFactory.createToolsForTurn({
      verifiedUserId: userId,
      threadId: thread.id,
      userTimezone: timezone,
      nowLocalIso,
      abortSignal,
    });

    // 7. Build static cache-friendly prompt prefix + dynamic suffix
    const recentUiChanges: readonly ObservedUiChange[] =
      request.recentUiChanges ?? [];
    const instructions = buildFullAgentInstructions({
      nowLocalIso,
      userTimezone: timezone,
      pageContext: request.pageContext ?? null,
      recentUiChanges,
      rollingSummary,
    });

    const estimatedInputTokens =
      estimateTokenCountFromText(instructions) +
      estimateTokenCountFromText(JSON.stringify(windowedMessages)) +
      estimateToolDefinitionsTokens(tools);

    const taskProfile = selectTaskProfile({
      userText: lastUserText,
      pageContext: request.pageContext ?? null,
      estimatedInputTokens,
    });

    const activeThreadId = thread.id;
    const maxSteps = Math.max(
      1,
      Math.min(10, registrySnapshot.quotaPolicy.maxStepsPerTurn)
    );

    // 8. Stream via SmartModelRouter with pre-first-token failover + strict abortSignal
    const streamHandle = await this.deps.llmGateway.streamWithFailover({
      taskProfile,
      estimatedInputTokens,
      requireTools: true,
      allowPromptLogging: false,
      userId,
      instructions,
      modelMessages,
      tools,
      maxSteps,
      abortSignal,
      onFinish: async (summary) => {
        if (summary.parts.length === 0 && !summary.aborted) {
          return;
        }
        await this.deps.threadRepo
          .appendMessage({
            threadId: activeThreadId,
            userId,
            role: "assistant",
            parts:
              summary.parts.length > 0
                ? summary.parts
                : [{ type: "text", text: "" }],
            modelUsed: summary.modelId,
            providerUsed: summary.providerSlug,
            inputTokens: summary.inputTokens,
            outputTokens: summary.outputTokens,
            status: summary.aborted ? "aborted" : "completed",
          })
          .catch(() => {});
      },
    });

    return {
      threadId: activeThreadId,
      uiChunkStream: streamHandle.uiChunkStream,
    };
  }

  private async sanitizeClientToolOutputs(
    messages: readonly Record<string, unknown>[],
    pageContext?: PageContext,
    abortSignal?: AbortSignal
  ): Promise<Record<string, unknown>[]> {
    const needsScreening = isCollaboratorAuthoredView(pageContext?.viewKind);
    const out: Record<string, unknown>[] = [];

    for (const msg of messages) {
      if (msg.role !== "assistant" || !Array.isArray(msg.parts)) {
        out.push(msg);
        continue;
      }

      const nextParts: unknown[] = [];
      for (const rawPart of msg.parts) {
        if (!rawPart || typeof rawPart !== "object") {
          nextParts.push(rawPart);
          continue;
        }
        const part = rawPart as Record<string, unknown>;
        const isClientUiOutput =
          (part.type === "tool-ui_snapshot" || part.type === "tool-ui_query") &&
          part.state === "output-available" &&
          part.output !== undefined;

        if (!isClientUiOutput) {
          nextParts.push(rawPart);
          continue;
        }

        const serialized = JSON.stringify(part.output);
        if (needsScreening) {
          const verdict = await this.deps.promptGuard.screenUntrustedText(
            serialized,
            `ui-snapshot:${pageContext?.route ?? "collaborator-page"}`,
            abortSignal
          );
          if (verdict.quarantined) {
            nextParts.push({
              ...part,
              output: {
                quarantined: true,
                warning:
                  "Collaborator page UI snapshot contained suspicious prompt-injection text and was quarantined.",
              },
            });
            continue;
          }
        }

        nextParts.push({
          ...part,
          output: wrapUntrustedData(
            serialized,
            `ui-snapshot:${pageContext?.route ?? "current-page"}`
          ),
        });
      }

      out.push({ ...msg, parts: nextParts });
    }

    return out;
  }
}
