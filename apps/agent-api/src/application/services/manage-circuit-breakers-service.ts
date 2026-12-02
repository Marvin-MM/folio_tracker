import type {
  CircuitBreakersSnapshot,
  ResetCircuitBreakerRequest,
} from "@repo/contracts";
import type { ManageCircuitBreakersUseCase } from "../ports/inbound/manage-circuit-breakers-use-case";
import type { CircuitBreakerPort } from "../ports/outbound/circuit-breaker-port";

export class ManageCircuitBreakersService
  implements ManageCircuitBreakersUseCase
{
  constructor(private readonly circuitBreaker: CircuitBreakerPort) {}

  listSnapshot(): Promise<CircuitBreakersSnapshot> {
    return this.circuitBreaker.getSnapshot();
  }

  async reset(
    input: ResetCircuitBreakerRequest
  ): Promise<{ clearedCount: number }> {
    if (input.resetAll) {
      const clearedCount = await this.circuitBreaker.resetAllCooldowns();
      return { clearedCount };
    }

    const removed = await this.circuitBreaker.resetCooldown(
      input.credentialId,
      input.modelId
    );
    return { clearedCount: removed ? 1 : 0 };
  }
}
