import type { ProbeStatus } from "@repo/contracts";
import type {
  AiCredentialEntity,
  AiModelEntity,
  AiProviderEntity,
  AiRegistrySnapshot,
} from "../../../domain/entities/routing";

export interface ModelLookupTarget {
  readonly provider: AiProviderEntity;
  readonly model: AiModelEntity;
  readonly credentials: readonly AiCredentialEntity[];
}

export interface AiRegistryPort {
  getSnapshot(): Promise<AiRegistrySnapshot>;
  getModelTarget(
    modelRowId: string,
    credentialId?: string
  ): Promise<ModelLookupTarget | null>;
  decryptCredentialKey(credentialId: string): Promise<string>;
  recordModelProbeResult(params: {
    modelRowId: string;
    status: ProbeStatus;
    latencyMs: number;
    probedAtMs: number;
  }): Promise<void>;
  bustCache(): void;
}
