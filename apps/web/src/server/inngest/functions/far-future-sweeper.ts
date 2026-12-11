import {
  INNGEST_CRON_CONCURRENCY,
  inngest,
} from "@repo/core/inngest-client";
import { defaultCronHeartbeatTracker } from "@repo/core/providers/cron-heartbeat";
import {
  DEFAULT_SWEEPER_BATCH_SIZE,
  reminderService,
} from "@repo/core/services/reminder-service";

const MAX_BATCHES_PER_INVOCATION = 50;

/**
 * Daily UTC sweeper promoting `pending_far` reminders entering the 14-day horizon
 * to `scheduled` in bounded `LIMIT 200` chunks inside isolated `step.run()` steps
 * with batched deterministic `inngest.send()` calls.
 */
export const farFutureReminderSweeperFn = inngest.createFunction(
  {
    id: "far-future-reminder-sweeper",
    concurrency: { limit: INNGEST_CRON_CONCURRENCY },
    retries: 4,
    triggers: [{ cron: "0 0 * * *" }],
  },
  async ({ event, step }) => {
    const tickNowMs = event.ts ?? Date.now();
    let totalPromoted = 0;
    let batchNumber = 0;

    while (batchNumber < MAX_BATCHES_PER_INVOCATION) {
      batchNumber += 1;
      const promotedInBatch = await step.run(`batch-${batchNumber}`, async () => {
        const promoted = await reminderService.sweepFarFutureReminders(
          DEFAULT_SWEEPER_BATCH_SIZE
        );
        if (promoted < DEFAULT_SWEEPER_BATCH_SIZE) {
          await defaultCronHeartbeatTracker.record(
            "far-future-reminder-sweeper",
            {
              status: "ok",
              nowMs: tickNowMs,
              summary: `promoted=${totalPromoted + promoted}`,
            }
          );
        }
        return promoted;
      });

      totalPromoted += promotedInBatch;
      if (promotedInBatch < DEFAULT_SWEEPER_BATCH_SIZE) {
        break;
      }
    }

    return {
      promoted: totalPromoted,
      batches: batchNumber,
    };
  }
);
