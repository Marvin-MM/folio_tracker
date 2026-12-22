import {
  INNGEST_CRON_CONCURRENCY,
  inngest,
  normalizeCronTickMs,
} from "@repo/core/inngest-client";
import { defaultCronHeartbeatTracker } from "@repo/core/providers/cron-heartbeat";
import {
  DEFAULT_OUTBOX_MIN_AGE_MS,
  DEFAULT_SWEEPER_BATCH_SIZE,
  reminderService,
} from "@repo/core/services/reminder-service";
import { reconcileNotifications } from "@repo/core/services/notification-outbox";

const MAX_BATCHES_PER_INVOCATION = 50;

/**
 * Outbox Reconciliation cron (every 15 minutes — Inngest Free Plan safe):
 * Combines the initial reminder + notification outbox pass into a single
 * `step.run` (1 step when idle instead of 3, dropping idle monthly executions
 * from ~43,200/mo down to ~5,760/mo) and only spawns follow-up bounded
 * `LIMIT 200` chunks when a backlog actually exists.
 */
export const reconcileUndispatchedRemindersFn = inngest.createFunction(
  {
    id: "reconcile-undispatched-reminders",
    concurrency: { limit: INNGEST_CRON_CONCURRENCY },
    retries: 4,
    triggers: [{ cron: "*/15 * * * *" }],
  },
  async ({ event, step }) => {
    const tickNowMs = normalizeCronTickMs(event.ts ?? Date.now(), 15);
    const cutoff = tickNowMs - DEFAULT_OUTBOX_MIN_AGE_MS;

    const initial = await step.run("reconcile-initial", async () => {
      try {
        const [reconciledReminders, recoveredReminders, notifPage] = await Promise.all([
          reminderService.reconcileUndispatchedBatch(
            DEFAULT_SWEEPER_BATCH_SIZE,
            DEFAULT_OUTBOX_MIN_AGE_MS
          ),
          reminderService.recoverOverdueBatch(),
          reconcileNotifications(undefined, undefined, { cutoff }),
        ]);
        if (
          reconciledReminders < DEFAULT_SWEEPER_BATCH_SIZE &&
          !notifPage.next
        ) {
          await defaultCronHeartbeatTracker.record(
            "reconcile-undispatched-reminders",
            {
              status: "ok",
              nowMs: tickNowMs,
              summary: `reminders=${reconciledReminders}, recovered=${recoveredReminders}, notifications=${notifPage.delivered}`,
            }
          );
        }
        return { reconciledReminders, notifPage };
      } catch (error) {
        await defaultCronHeartbeatTracker.record(
          "reconcile-undispatched-reminders",
          {
            status: "error",
            nowMs: tickNowMs,
            summary:
              error instanceof Error
                ? error.message.slice(0, 140)
                : "Reconcile execution failed",
          }
        );
        throw error;
      }
    });

    let totalReconciled = initial.reconciledReminders;
    let batchNumber = 1;

    while (
      totalReconciled === batchNumber * DEFAULT_SWEEPER_BATCH_SIZE &&
      batchNumber < MAX_BATCHES_PER_INVOCATION
    ) {
      batchNumber += 1;
      const reconciledInBatch = await step.run(
        `batch-${batchNumber}`,
        async () =>
          reminderService.reconcileUndispatchedBatch(
            DEFAULT_SWEEPER_BATCH_SIZE,
            DEFAULT_OUTBOX_MIN_AGE_MS
          )
      );

      totalReconciled += reconciledInBatch;
      if (reconciledInBatch < DEFAULT_SWEEPER_BATCH_SIZE) {
        break;
      }
    }

    let notifications = initial.notifPage.delivered;
    let unreadable = initial.notifPage.unreadable;
    let cursor = initial.notifPage.next;

    for (let page = 1; cursor && page < MAX_BATCHES_PER_INVOCATION; page++) {
      const pageCursor = cursor;
      const result: Awaited<ReturnType<typeof reconcileNotifications>> =
        await step.run(`notification-batch-${page}`, () =>
          reconcileNotifications(undefined, undefined, {
            cutoff,
            after: pageCursor,
          })
        );
      notifications += result.delivered;
      unreadable += result.unreadable;
      cursor = result.next;
    }

    if (batchNumber > 1 || initial.notifPage.next) {
      await step.run("record-reconcile-heartbeat", async () => {
        await defaultCronHeartbeatTracker.record(
          "reconcile-undispatched-reminders",
          {
            status: "ok",
            nowMs: tickNowMs,
            summary: `reminders=${totalReconciled}, notifications=${notifications}`,
          }
        );
      });
    }

    return {
      notifications,
      unreadable,
      reconciled: totalReconciled,
      batches: batchNumber,
    };
  }
);
