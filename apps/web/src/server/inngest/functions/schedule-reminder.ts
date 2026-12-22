import { exhaustedPushResult } from "@/server/inngest/functions/push-fallback";
import { canUserReadEntity } from "@/server/dal/auth-guard";
import {
  reminderRepository,
  type ReminderRepository,
} from "@repo/core/dal/reminder-repository";
import { db, type AppDatabase } from "@repo/db";
import { getReminderTarget, type ReminderTarget } from "@repo/db/schema";
import {
  INNGEST_CONCURRENCY_LIMIT,
  inngest,
} from "@repo/core/inngest-client";
import { reminderScheduledEvent } from "@/server/inngest/events";
import { EmailNotificationChannel } from "@repo/core/providers/channels/email-notification-channel";
import { InAppNotificationChannel } from "@repo/core/providers/channels/in-app-notification-channel";
import { WebPushNotificationChannel } from "@repo/core/providers/channels/web-push-notification-channel";
import type {
  NotificationChannel,
  NotificationDispatchResult,
  NotificationPayload,
} from "@repo/core/providers/notification-channel";
import {
  reminderService,
  type ReminderService,
} from "@repo/core/services/reminder-service";

const defaultInAppChannel = new InAppNotificationChannel();
const defaultWebPushChannel = new WebPushNotificationChannel();
const defaultEmailChannel = new EmailNotificationChannel();

export interface ScheduledReminderDeliveryInput {
  reminderId: string;
  userId: string;
  taskId: string | null;
  noteId: string | null;
  remindAt: number;
  version: number;
}

export interface ScheduledReminderDeliveryDeps {
  database?: AppDatabase;
  reminders?: ReminderRepository;
  reminderService?: ReminderService;
  inAppChannel?: NotificationChannel;
  webPushChannel?: NotificationChannel;
  emailChannel?: NotificationChannel;
  runStep?: <T>(stepId: string, fn: () => Promise<T>) => Promise<T>;
}

export type ScheduledReminderDeliveryOutcome =
  | {
      status: "cancelled_access_revoked";
      reminderId: string;
      expectedVersion: number;
    }
  | {
      status: "cancelled_target_closed";
      reminderId: string;
      expectedVersion: number;
    }
  | {
      status: "skipped_stale_or_cancelled";
      reminderId: string;
      expectedVersion: number;
    }
  | {
      status: "delivered";
      reminderId: string;
      version: number;
      channels: NotificationDispatchResult[];
    };

/**
 * Pure, testable wakeup delivery orchestrator shared by Inngest `scheduleReminderFn`
 * and Vitest security/concurrency tests.
 *
 * SECURITY INVARIANT:
 * 1. Re-verifies `canUserReadEntity()` directly against Turso BEFORE loading entity
 *    content or firing any Push/Email channel. If access was revoked while sleeping
 *    (e.g., viewer removed from shared project), marks reminder `'cancelled'` and
 *    sends NOTHING.
 * 2. Atomically claims `WHERE id = ? AND user_id = ? AND status = 'scheduled' AND version = ? RETURNING *`
 *    so concurrent wakeups or retries can never double-send.
 */
export async function executeScheduledReminderDelivery(
  input: ScheduledReminderDeliveryInput,
  deps: ScheduledReminderDeliveryDeps = {}
): Promise<ScheduledReminderDeliveryOutcome> {
  const database = deps.database ?? db;
  const remRepo = deps.reminders ?? reminderRepository;
  const remSvc = deps.reminderService ?? reminderService;
  const inApp = deps.inAppChannel ?? defaultInAppChannel;
  const webPush = deps.webPushChannel ?? defaultWebPushChannel;
  const email = deps.emailChannel ?? defaultEmailChannel;
  const runStep =
    deps.runStep ?? (async <T>(_id: string, fn: () => Promise<T>) => fn());

  const { reminderId, userId, taskId, noteId, version } = input;

  // 1. Re-verify tenant read authorization directly in Turso BEFORE touching content
  //    and that the task is still open: completing a shared task only cancels the
  //    reminders of the person who completed it, not those of their teammates.
  const target = { taskId, noteId } as ReminderTarget;
  const readiness = await runStep("verify-reminder-target", async () => {
    if (!(await canUserReadEntity(userId, target, database))) return "revoked" as const;
    return (await remRepo.isTargetOpen(target, database)) ? ("ready" as const) : ("closed" as const);
  });

  if (readiness !== "ready") {
    await runStep("cancel-revoked-reminder", async () => {
      await remSvc.cancelForRevokedAccess(reminderId, userId, version);
    });
    return {
      status: readiness === "closed" ? "cancelled_target_closed" : "cancelled_access_revoked",
      reminderId,
      expectedVersion: version,
    };
  }

  // 2. Atomically claim reminder for delivery (0 rows -> already sent/edited/cancelled)
  const claimed = await runStep("verify-and-claim-reminder", async () => {
    return remSvc.verifyAndClaimForDelivery(reminderId, userId, version);
  });

  if (!claimed) {
    return {
      status: "skipped_stale_or_cancelled",
      reminderId,
      expectedVersion: version,
    };
  }

  const claimedTarget = getReminderTarget(claimed);

  const send = async (
    channel: NotificationChannel,
    pushDelivered?: boolean
  ): Promise<NotificationDispatchResult> => {
    const summary = await remRepo.getEntitySummary(
      claimedTarget.entityType === "task"
        ? { taskId: claimedTarget.entityId }
        : { noteId: claimedTarget.entityId },
      userId,
      database
    );
    if (!summary)
      return {
        channel: channel.name,
        delivered: false,
        skipped: true,
        detail: "Access revoked.",
      };
    const payload: NotificationPayload = {
      userId,
      type: "reminder.due",
      title: summary.title,
      body: summary.snippet,
      entityType: claimedTarget.entityType,
      entityId: claimedTarget.entityId,
      reminderId,
      deliveryKey: `reminder-${reminderId}-v${version}`,
      deepLink: summary.deepLink,
      remindAt: claimed.remindAt,
      timezone: claimed.timezone,
      pushDelivered,
    };
    return channel.send(payload);
  };

  const [inAppResult, webPushResult] = await Promise.all([
    runStep("dispatch-in-app", () => send(inApp)),
    runStep("dispatch-web-push", () => send(webPush)).catch(exhaustedPushResult),
  ]);
  const emailResult = await runStep("dispatch-email", () =>
    send(email, webPushResult.delivered)
  );
  if (
    [inAppResult, webPushResult, emailResult].every(
      (result) => result.detail === "Access revoked."
    )
  ) {
    await runStep("cancel-revoked-claim", () =>
      remSvc.cancelForRevokedAccess(
        reminderId,
        userId,
        version,
        claimed.sentAt ?? undefined
      )
    );
    return { status: "cancelled_access_revoked", reminderId, expectedVersion: version };
  }

  return {
    status: "delivered",
    reminderId,
    version,
    channels: [inAppResult, webPushResult, emailResult],
  };
}

export const scheduleReminderFn = inngest.createFunction(
  {
    id: "schedule-reminder",
    concurrency: { limit: INNGEST_CONCURRENCY_LIMIT },
    retries: 4,
    triggers: [reminderScheduledEvent],
    cancelOn: [
      {
        event: "app/reminder.cancelled",
        if: "async.data.reminderId == event.data.reminderId && async.data.version >= event.data.version",
      },
      {
        event: "app/reminder.rescheduled",
        if: "async.data.reminderId == event.data.reminderId && async.data.version > event.data.version",
      },
    ],
  },
  async ({ event, step }) => {
    const dueAtMs = event.data.remindAt;
    if (Number.isFinite(dueAtMs) && dueAtMs > (event.ts ?? Date.now()) + 2_000) {
      await step.sleepUntil("wait-until-due", new Date(dueAtMs));
    }

    return executeScheduledReminderDelivery(event.data, {
      runStep: async <T>(stepId: string, fn: () => Promise<T>): Promise<T> =>
        (await step.run(stepId, fn)) as T,
    });
  }
);
