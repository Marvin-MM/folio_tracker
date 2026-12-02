import type {
  QuotaBucket,
  QuotaConsumptionResult,
} from "../../../domain/entities/routing";

export interface QuotaPort {
  /**
   * Atomically increments and checks the user's daily quota for the given bucket.
   * Throws `QuotaExceededError` (HTTP 429) with `resetAtMs` when exceeded.
   */
  consumeOrThrow(params: {
    userId: string;
    bucket: QuotaBucket;
    limit: number;
  }): Promise<QuotaConsumptionResult>;

  getUsage(params: {
    userId: string;
    bucket: QuotaBucket;
    limit: number;
  }): Promise<QuotaConsumptionResult>;
}
