import type { ProbeModelRequest, ProbeModelResult } from "@repo/contracts";
import type { ProbeModelUseCase } from "../ports/inbound/probe-model-use-case";
import type { AiRegistryPort } from "../ports/outbound/ai-registry-port";
import type { LlmGatewayPort } from "../ports/outbound/llm-gateway-port";

export class ProbeModelService implements ProbeModelUseCase {
  constructor(
    private readonly deps: {
      readonly llmGateway: LlmGatewayPort;
      readonly aiRegistry: AiRegistryPort;
    }
  ) {}

  async execute(
    input: ProbeModelRequest,
    abortSignal?: AbortSignal
  ): Promise<ProbeModelResult> {
    const result = await this.deps.llmGateway.probeModel({
      modelRowId: input.modelRowId,
      credentialId: input.credentialId,
      abortSignal,
    });

    await this.deps.aiRegistry.recordModelProbeResult({
      modelRowId: result.modelRowId,
      status: result.status,
      latencyMs: result.latencyMs,
      probedAtMs: result.probedAtMs,
    });

    return result;
  }
}
