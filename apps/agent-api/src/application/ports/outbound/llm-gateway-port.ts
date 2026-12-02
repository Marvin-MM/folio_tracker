import type { ProbeModelResult } from "@repo/contracts";
import type {
  CandidateSelectionInput,
  RoutedCandidate,
} from "../../../domain/entities/routing";

export interface LlmTextMessage {
  readonly role: "user" | "assistant" | "system";
  readonly content: string;
}

export interface LlmStreamRequest extends CandidateSelectionInput {
  readonly instructions: string;
  readonly messages: readonly LlmTextMessage[];
  readonly tools?: Record<string, unknown>;
  readonly maxOutputTokens?: number;
  readonly temperature?: number;
  readonly abortSignal?: AbortSignal;
  readonly onUsage?: (usage: {
    providerSlug: string;
    modelId: string;
    inputTokens: number;
    outputTokens: number;
  }) => Promise<void> | void;
}

export interface LlmGenerateRequest extends CandidateSelectionInput {
  readonly instructions?: string;
  readonly prompt: string;
  readonly maxOutputTokens?: number;
  readonly temperature?: number;
  readonly abortSignal?: AbortSignal;
}

export interface LlmGenerateResult {
  readonly text: string;
  readonly providerSlug: string;
  readonly modelId: string;
  readonly credentialId: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly failoverCount: number;
}

export interface LlmStreamFailoverHandle {
  /**
   * ReadableStream of AI SDK UI message chunks (typed neutrally in the port so
   * `application/` keeps zero AI SDK dependency).
   */
  readonly uiChunkStream: ReadableStream<unknown>;
  readonly selectedCandidates: readonly RoutedCandidate[];
}

export interface LlmGatewayPort {
  selectCandidates(input: CandidateSelectionInput): Promise<RoutedCandidate[]>;

  streamWithFailover(
    request: LlmStreamRequest
  ): Promise<LlmStreamFailoverHandle>;

  generateWithFailover(
    request: LlmGenerateRequest
  ): Promise<LlmGenerateResult>;

  probeModel(params: {
    modelRowId: string;
    credentialId?: string;
    abortSignal?: AbortSignal;
  }): Promise<ProbeModelResult>;

  bustProviderCache(): void;
}
