import {
  INNGEST_CRON_CONCURRENCY,
  inngest,
} from "@repo/core/inngest-client";
import {
  systemNudgeService,
  type DispatchBatchPageResult,
  type SystemNudgeService,
} from "@repo/core/services/system-nudge-service";

const NUDGE_BATCH_SIZE = 200;
const MAX_BATCHES_PER_INVOCATION = 50;

export async function runSystemDailyNudgeBatch(
  params: {
    limit?: number;
    afterUserId?: string | null;
    nowMs?: number;
  } = {},
  service: SystemNudgeService = systemNudgeService
): Promise<DispatchBatchPageResult> {
  return service.dispatchBatchPage({
    limit: params.limit ?? NUDGE_BATCH_SIZE,
    afterUserId: params.afterUserId ?? null,
    nowMs: params.nowMs ?? Date.now(),
  });
}

/**
 * Hourly paginated Inngest cron dispatching push-only daily system nudges.
 * Uses singleton cron concurrency (`INNGEST_CRON_CONCURRENCY = 1`, Inngest Free
 * Plan compatible) and bounded `LIMIT 200` `step.run` chunks so each Vercel
 * serverless invocation finishes well under 10s.
 */
export const systemDailyNudgeDispatcherFn = inngest.createFunction(
  {
    id: "system-daily-nudge-dispatcher",
    concurrency: { limit: INNGEST_CRON_CONCURRENCY },
    retries: 2,
    triggers: [{ cron: "0 * * * *" }],
  },
  async ({ step }) => {
    const nowMs = await step.run("capture-clock", () => Date.now());

    let totalChecked = 0;
    let totalDelivered = 0;
    let totalFailedExpired = 0;
    let totalSkipped = 0;
    let totalAlreadyClaimed = 0;
    let totalTransientErrors = 0;
    let batchNumber = 0;
    let cursor: string | null = null;

    while (batchNumber < MAX_BATCHES_PER_INVOCATION) {
      const batchCursor: string | null = cursor;
      batchNumber += 1;

      const batchResult: DispatchBatchPageResult = await step.run(
        `nudge-batch-${batchNumber}`,
        async () =>
          runSystemDailyNudgeBatch({
            limit: NUDGE_BATCH_SIZE,
            afterUserId: batchCursor,
            nowMs,
          })
      );

      totalChecked += batchResult.candidatesChecked;
      totalDelivered += batchResult.delivered;
      totalFailedExpired += batchResult.failedExpired;
      totalSkipped += batchResult.skipped;
      totalAlreadyClaimed += batchResult.alreadyClaimed;
      totalTransientErrors += batchResult.transientErrors;
      cursor = batchResult.lastUserId;

      if (batchResult.candidatesChecked < NUDGE_BATCH_SIZE || !cursor) {
        break;
      }
    }

    return {
      batches: batchNumber,
      candidatesChecked: totalChecked,
      delivered: totalDelivered,
      failedExpired: totalFailedExpired,
      skipped: totalSkipped,
      alreadyClaimed: totalAlreadyClaimed,
      transientErrors: totalTransientErrors,
    };
  }
);
