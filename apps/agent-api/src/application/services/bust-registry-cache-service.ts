import type { BustRegistryCacheUseCase } from "../ports/inbound/bust-registry-cache-use-case";
import type { AiRegistryPort } from "../ports/outbound/ai-registry-port";
import type { LlmGatewayPort } from "../ports/outbound/llm-gateway-port";

export class BustRegistryCacheService implements BustRegistryCacheUseCase {
  constructor(
    private readonly deps: {
      readonly aiRegistry: AiRegistryPort;
      readonly llmGateway: LlmGatewayPort;
    }
  ) {}

  execute(): { busted: true; timestampMs: number } {
    this.deps.aiRegistry.bustCache();
    this.deps.llmGateway.bustProviderCache();
    return {
      busted: true,
      timestampMs: Date.now(),
    };
  }
}
