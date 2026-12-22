import type { LlmGatewayPort } from "../../../application/ports/outbound/llm-gateway-port";
import type { ScopeClassifierPort } from "../../../application/ports/outbound/scope-classifier-port";
import { wrapUntrustedData } from "../../../domain/policies/prompt-guard-policy";
import { parseScopeCategory, SCOPE_CLASSIFIER_INSTRUCTIONS } from "../../../domain/policies/scope-guard-policy";
import type { ScopeGuardCategory } from "@repo/contracts";

const CLASSIFIER_TIMEOUT_MS = 2_500;

/** Small, fast model check for ambiguous turns. Fails open. */
export class LlmScopeClassifierAdapter implements ScopeClassifierPort {
  constructor(private readonly llmGateway: LlmGatewayPort) {}

  async classify(
    text: string,
    options: { readonly userId: string; readonly abortSignal?: AbortSignal },
  ): Promise<ScopeGuardCategory | null> {
    const timeout = AbortSignal.timeout(CLASSIFIER_TIMEOUT_MS);
    const abortSignal = options.abortSignal ? AbortSignal.any([options.abortSignal, timeout]) : timeout;
    try {
      const result = await this.llmGateway.generateWithFailover({
        taskProfile: "fast_router",
        estimatedInputTokens: 320 + Math.ceil(text.length / 3.5),
        requireTools: false,
        allowPromptLogging: false,
        userId: options.userId,
        instructions: SCOPE_CLASSIFIER_INSTRUCTIONS,
        prompt: wrapUntrustedData(text.slice(0, 1_200), "user-message"),
        maxOutputTokens: 12,
        temperature: 0,
        abortSignal,
      });
      return parseScopeCategory(result.text);
    } catch {
      return null;
    }
  }
}
