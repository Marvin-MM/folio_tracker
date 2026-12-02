import type { PromptGuardVerdict } from "../../../domain/entities/research";

export interface PromptGuardPort {
  screenUntrustedText(
    rawText: string,
    sourceLabel: string,
    abortSignal?: AbortSignal
  ): Promise<PromptGuardVerdict>;
}
