import type {
  CircuitBreakersSnapshot,
  ResetCircuitBreakerRequest,
} from "@repo/contracts";

export interface ManageCircuitBreakersUseCase {
  listSnapshot(): Promise<CircuitBreakersSnapshot>;
  reset(input: ResetCircuitBreakerRequest): Promise<{ clearedCount: number }>;
}
