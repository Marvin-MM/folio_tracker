import type { ProbeModelRequest, ProbeModelResult } from "@repo/contracts";

export interface ProbeModelUseCase {
  execute(
    input: ProbeModelRequest,
    abortSignal?: AbortSignal
  ): Promise<ProbeModelResult>;
}
