import type { NudgeSuppressionReason } from "@repo/contracts";
import {
  INNGEST_CRON_CONCURRENCY,
  inngest,
  normalizeCronTickMs,
} from "@repo/core/inngest-client";
import { defaultCronHeartbeatTracker } from "@repo/core/providers/cron-heartbeat";
import {
  systemNudgeService,
  type DispatchBatchPageResult,
  type SystemNudgeService,
} from "@repo/core/services/system-nudge-service";

const NUDGE_BATCH_SIZE = 200;
const MAX_BATCHES_PER_INVOCATION = 50;

function formatSkippedReasons(
  reasons: Partial<Record<NudgeSuppressionReason, number>>
): string {
  const entries = (
    Object.entries(reasons) as Array<[NudgeSuppressionReason, number]>
  )
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);
  if (entries.length === 0) return "";
  return ` (${entries.map(([k, v]) => `${k}:${v}`).join(", ")})`;
}

function mergeSkippedReasons(
  target: Partial<Record<NudgeSuppressionReason, number>>,
  incoming: Partial<Record<NudgeSuppressionReason, number>>
): Partial<Record<NudgeSuppressionReason, number>> {
  const merged = { ...target };
  for (const [reason, count] of Object.entries(incoming) as Array<
    [NudgeSuppressionReason, number]
  >) {
    merged[reason] = (merged[reason] ?? 0) + count;
  }
  return merged;
}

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
 * Plan compatible), deterministic `event.ts` clock snapping (zero extra
 * `capture-clock` step execution), and bounded `LIMIT 200` chunks.
 */
export const systemDailyNudgeDispatcherFn = inngest.createFunction(
  {
    id: "system-daily-nudge-dispatcher",
    concurrency: { limit: INNGEST_CRON_CONCURRENCY },
    retries: 2,
    triggers: [{ cron: "0 * * * *" }],
  },
  async ({ event, step }) => {
    const nowMs = normalizeCronTickMs(event.ts ?? Date.now(), 60);

    let totalChecked = 0;
    let totalDelivered = 0;
    let totalFailedExpired = 0;
    let totalSkipped = 0;
    let totalSkippedByReason: Partial<Record<NudgeSuppressionReason, number>> =
      {};
    let totalAlreadyClaimed = 0;
    let totalTransientErrors = 0;
    let batchNumber = 0;
    let cursor: string | null = null;

    while (batchNumber < MAX_BATCHES_PER_INVOCATION) {
      const batchCursor: string | null = cursor;
      batchNumber += 1;

      const batchResult: DispatchBatchPageResult = await step.run(
        `nudge-batch-${batchNumber}`,
        async () => {
          try {
            const result = await runSystemDailyNudgeBatch({
              limit: NUDGE_BATCH_SIZE,
              afterUserId: batchCursor,
              nowMs,
            });
            if (result.candidatesChecked < NUDGE_BATCH_SIZE || !result.lastUserId) {
              const combinedReasons = mergeSkippedReasons(
                totalSkippedByReason,
                result.skippedByReason
              );
              await defaultCronHeartbeatTracker.record(
                "system-daily-nudge-dispatcher",
                {
                  status: "ok",
                  nowMs,
                  summary: `checked=${totalChecked + result.candidatesChecked}, delivered=${totalDelivered + result.delivered}, skipped=${totalSkipped + result.skipped}${formatSkippedReasons(combinedReasons)}`,
                }
              );
            }
            return result;
          } catch (error) {
            await defaultCronHeartbeatTracker.record(
              "system-daily-nudge-dispatcher",
              {
                status: "error",
                nowMs,
                summary:
                  error instanceof Error
                    ? error.message.slice(0, 140)
                    : "Nudge batch execution failed",
              }
            );
            throw error;
          }
        }
      );

      totalChecked += batchResult.candidatesChecked;
      totalDelivered += batchResult.delivered;
      totalFailedExpired += batchResult.failedExpired;
      totalSkipped += batchResult.skipped;
      totalSkippedByReason = mergeSkippedReasons(
        totalSkippedByReason,
        batchResult.skippedByReason
      );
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
      skippedByReason: totalSkippedByReason,
      alreadyClaimed: totalAlreadyClaimed,
      transientErrors: totalTransientErrors,
    };
  }
);
