import {
  buildCompactionPrompt,
  planContextCompaction,
  type CompactableMessage,
} from "../../domain/policies/compaction-policy";
import { estimateTokenCountFromText } from "../../domain/policies/prompt-policy";
import type {
  AgentThreadRepositoryPort,
  ThreadEntity,
  ThreadMessageEntity,
} from "../ports/outbound/agent-thread-repository-port";
import type { LlmGatewayPort } from "../ports/outbound/llm-gateway-port";

function summarizeMessageParts(partsJson: string): string {
  try {
    const parsed = JSON.parse(partsJson) as Array<Record<string, unknown>>;
    if (!Array.isArray(parsed)) return "";
    const snippets: string[] = [];
    for (const part of parsed) {
      if (part.type === "text" && typeof part.text === "string") {
        snippets.push(part.text.trim());
      } else if (
        part.type === "system_event" &&
        typeof part.text === "string"
      ) {
        snippets.push(`[System event] ${part.text.trim()}`);
      } else if (
        typeof part.type === "string" &&
        part.type.startsWith("tool-")
      ) {
        const toolName = part.type.slice("tool-".length);
        const output = part.output as Record<string, unknown> | undefined;
        const summary =
          typeof output?.summary === "string" ? `: ${output.summary}` : "";
        snippets.push(`[Tool ${toolName}${summary}]`);
      }
    }
    return snippets.join(" ").slice(0, 480);
  } catch {
    return "";
  }
}

export interface ContextCompactorServiceDeps {
  readonly threadRepo: AgentThreadRepositoryPort;
  readonly llmGateway: LlmGatewayPort;
}

export class ContextCompactorService {
  private readonly threadRepo: AgentThreadRepositoryPort;
  private readonly llmGateway: LlmGatewayPort;

  constructor(deps: ContextCompactorServiceDeps) {
    this.threadRepo = deps.threadRepo;
    this.llmGateway = deps.llmGateway;
  }

  /**
   * Checks whether uncompacted thread history exceeds 16 messages. If so,
   * summarizes older messages into `agent_threads.rollingSummary` and advances
   * `compactedUpToMessageId`. Fails soft if summarization encounters an
   * upstream outage so the user's active turn never blocks.
   */
  async compactIfNeeded(input: {
    userId: string;
    thread: ThreadEntity;
    messages: readonly ThreadMessageEntity[];
    abortSignal?: AbortSignal;
  }): Promise<{ rollingSummary: string | null; compacted: boolean; compactedThrough?: string }> {
    const startIdx = input.thread.compactedUpToMessageId
      ? input.messages.findIndex(
          (m) => m.id === input.thread.compactedUpToMessageId
        ) + 1
      : 0;

    const uncompacted = input.messages.slice(Math.max(0, startIdx));
    const compactable: CompactableMessage[] = uncompacted.map((m) => ({
      id: m.id,
      role: m.role,
      textSummary: summarizeMessageParts(m.partsJson),
    }));

    const plan = planContextCompaction(compactable);
    if (!plan.shouldCompact || !plan.newCompactedUpToMessageId) {
      return {
        rollingSummary: input.thread.rollingSummary,
        compacted: false,
      };
    }

    const prompt = buildCompactionPrompt(
      input.thread.rollingSummary,
      plan.messagesToSummarize
    );

    try {
      const result = await this.llmGateway.generateWithFailover({
        taskProfile: "fast_router",
        estimatedInputTokens: estimateTokenCountFromText(prompt),
        requireTools: false,
        allowPromptLogging: false,
        prompt,
        maxOutputTokens: 320,
        temperature: 0.1,
        abortSignal: input.abortSignal,
      });

      const nextSummary = result.text.trim();
      if (!nextSummary) {
        return {
          rollingSummary: input.thread.rollingSummary,
          compacted: false,
        };
      }

      await this.threadRepo.updateThreadMetadata({
        userId: input.userId,
        threadId: input.thread.id,
        rollingSummary: nextSummary,
        compactedUpToMessageId: plan.newCompactedUpToMessageId,
      });

      return {
        rollingSummary: nextSummary,
        compacted: true,
        compactedThrough: plan.newCompactedUpToMessageId,
      };
    } catch {
      return {
        rollingSummary: input.thread.rollingSummary,
        compacted: false,
      };
    }
  }
}
