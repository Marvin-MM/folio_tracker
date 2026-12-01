import type { VectorSearchHit, VectorSearchRequest } from "@repo/contracts";

export interface SearchVectorsUseCase {
  execute(userId: string, request: VectorSearchRequest): Promise<VectorSearchHit[]>;
}
