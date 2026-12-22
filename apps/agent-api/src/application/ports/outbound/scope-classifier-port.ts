import type { ScopeGuardCategory } from "@repo/contracts";

/**
 * Optional tie-breaker for turns the deterministic scope guard cannot decide.
 * Implementations must fail open (return null) so an outage never blocks
 * legitimate workspace requests.
 */
export interface ScopeClassifierPort {
  classify(
    text: string,
    options: { readonly userId: string; readonly abortSignal?: AbortSignal }
  ): Promise<ScopeGuardCategory | null>;
}
