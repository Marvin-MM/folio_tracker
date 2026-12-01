import type { AiAdapterType, TaskProfile } from "@repo/contracts";

export interface LlmModelCandidate {
  readonly providerSlug: string;
  readonly adapterType: AiAdapterType;
  readonly modelId: string;
  readonly taskProfile: TaskProfile;
}
