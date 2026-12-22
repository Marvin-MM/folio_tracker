import type { LlmGatewayPort } from "../../../application/ports/outbound/llm-gateway-port";
import type { PromptGuardPort } from "../../../application/ports/outbound/prompt-guard-port";
import type { PromptGuardVerdict } from "../../../domain/entities/research";
import {
  applyHeuristicFallbackSanitization,
  chunkForPromptGuard,
  parsePromptGuardOutput,
  wrapUntrustedData,
} from "../../../domain/policies/prompt-guard-policy";

export interface PromptGuardSecurityEvent {
  readonly event: "agent.prompt_guard.quarantined" | "agent.prompt_guard.fallback";
  readonly sourceLabel: string;
  readonly confidenceScore: number | null;
  readonly reason: string;
  readonly timestamp: string;
}

export interface GroqPromptGuardDeps {
  readonly llmGateway: LlmGatewayPort;
  readonly onSecurityEvent?: (event: PromptGuardSecurityEvent) => void;
}

export class GroqPromptGuardAdapter implements PromptGuardPort {
  private readonly llmGateway: LlmGatewayPort;
  private readonly onSecurityEvent: (event: PromptGuardSecurityEvent) => void;

  constructor(deps: GroqPromptGuardDeps) {
    this.llmGateway = deps.llmGateway;
    this.onSecurityEvent =
      deps.onSecurityEvent ??
      ((event) => {
        console.warn(JSON.stringify(event));
      });
  }

  async screenUntrustedText(
    rawText: string,
    sourceLabel: string,
    abortSignal?: AbortSignal
  ): Promise<PromptGuardVerdict> {
    const trimmed = rawText.trim();
    if (!trimmed) {
      return {
        status: "safe",
        sourceLabel,
        confidenceScore: 0,
        reason: "empty_input",
        safeContent: wrapUntrustedData("", sourceLabel),
        quarantined: false,
      };
    }

    const chunks = chunkForPromptGuard(trimmed);

    try {
      let maxScore: number | null = 0;

      for (const chunk of chunks) {
        const estimatedTokens = Math.ceil(chunk.length / 3.5);
        const result = await this.llmGateway.generateWithFailover({
          taskProfile: "prompt_guard",
          estimatedInputTokens: Math.min(480, estimatedTokens),
          requireTools: false,
          allowPromptLogging: false,
          prompt: chunk,
          maxOutputTokens: 16,
          temperature: 0,
          abortSignal,
        });

        const parsed = parsePromptGuardOutput(result.text);
        if (parsed.score !== null) {
          maxScore = Math.max(maxScore ?? 0, parsed.score);
        }

        if (parsed.malicious) {
          const reason = `Groq Prompt Guard flagged ${parsed.label} (score=${parsed.score ?? "categorical"}).`;
          this.onSecurityEvent({
            event: "agent.prompt_guard.quarantined",
            sourceLabel,
            confidenceScore: parsed.score,
            reason,
            timestamp: new Date().toISOString(),
          });

          return {
            status: "quarantined",
            sourceLabel,
            confidenceScore: parsed.score,
            reason,
            safeContent: wrapUntrustedData(
              "[Content quarantined by Prompt-Injection Firewall]",
              sourceLabel
            ),
            quarantined: true,
          };
        }
      }

      return {
        status: "safe",
        sourceLabel,
        confidenceScore: maxScore,
        reason: "prompt_guard_benign",
        safeContent: wrapUntrustedData(trimmed, sourceLabel),
        quarantined: false,
      };
    } catch (error) {
      const reason =
        error instanceof Error
          ? `Prompt Guard unavailable (${error.message}); applied heuristic sanitization.`
          : "Prompt Guard unavailable; applied heuristic sanitization.";

      const fallback = applyHeuristicFallbackSanitization(trimmed, sourceLabel);
      this.onSecurityEvent({
        event: "agent.prompt_guard.fallback",
        sourceLabel,
        confidenceScore: null,
        reason:
          fallback.matchedRules.length > 0
            ? `${reason} Matched rules: ${fallback.matchedRules.join(", ")}`
            : reason,
        timestamp: new Date().toISOString(),
      });

      return {
        status: "fallback_sanitized",
        sourceLabel,
        confidenceScore: null,
        reason,
        safeContent: fallback.sanitizedXml,
        quarantined: false,
        matchedRules: fallback.matchedRules,
      };
    }
  }
}
