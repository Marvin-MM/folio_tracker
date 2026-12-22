import { exhaustedPushResult } from "@/server/inngest/functions/push-fallback";
import {
  habitRepository,
  type HabitRepository,
} from "@repo/core/dal/habits";
import type { HabitLogRecord, HabitRecord } from "@repo/db/schema";
import {
  notificationRepository,
  type NotificationRepository,
} from "@repo/core/dal/notification-repository";
import {
  getLocalDateKey,
  getLocalTimeHHmm,
  habitCheckInLookbackStart,
  isValidTimeHHmm,
  needsHabitCheckIn,
  parseScheduledDaysJson,
} from "@repo/core/domain/habit-analytics";
import {
  INNGEST_CONCURRENCY_LIMIT,
  INNGEST_CRON_CONCURRENCY,
  inngest,
  normalizeCronTickMs,
} from "@repo/core/inngest-client";
import { defaultCronHeartbeatTracker } from "@repo/core/providers/cron-heartbeat";
import { habitNudgeEvent } from "@/server/inngest/events";
import { EmailNotificationChannel } from "@repo/core/providers/channels/email-notification-channel";
import { InAppNotificationChannel } from "@repo/core/providers/channels/in-app-notification-channel";
import { WebPushNotificationChannel } from "@repo/core/providers/channels/web-push-notification-channel";
import {
  defaultEventBus,
  type AppDomainEvent,
  type EventBus,
} from "@repo/core/providers/event-bus";
import type {
  NotificationChannel,
  NotificationDispatchResult,
  NotificationPayload,
} from "@repo/core/providers/notification-channel";

const NUDGE_BATCH_SIZE = 200;
const MAX_BATCHES_PER_INVOCATION = 50;

const defaultInAppChannel = new InAppNotificationChannel();
const defaultWebPushChannel = new WebPushNotificationChannel();
const defaultEmailChannel = new EmailNotificationChannel();

export interface HabitNudgePayload {
  userId: string;
  dateKey: string;
  slot: string;
  kind: "habit_preferred" | "evening_checkin";
  habitId: string | null;
  dedupKey: string;
  timezone: string;
}

export interface HabitNudgeDeliveryDeps {
  habits?: HabitRepository;
  notifications?: NotificationRepository;
  inAppChannel?: NotificationChannel;
  webPushChannel?: NotificationChannel;
  emailChannel?: NotificationChannel;
  runStep?: <T>(stepId: string, fn: () => Promise<T>) => Promise<T>;
  now?: () => number;
}

export type HabitNudgeDeliveryOutcome =
  | { status: "skipped_duplicate"; dedupKey: string }
  | { status: "skipped_out_of_date"; dedupKey: string }
  | { status: "skipped_already_logged_or_inactive"; dedupKey: string }
  | {
      status: "delivered";
      dedupKey: string;
      channels: NotificationDispatchResult[];
    };

type LogsByHabit = ReadonlyMap<string, ReadonlyMap<string, HabitLogRecord["status"]>>;

function groupLogsByHabit(logs: readonly HabitLogRecord[]): LogsByHabit {
  const byHabit = new Map<string, Map<string, HabitLogRecord["status"]>>();
  for (const log of logs) {
    const dates = byHabit.get(log.habitId) ?? new Map<string, HabitLogRecord["status"]>();
    dates.set(log.dateKey, log.status);
    byHabit.set(log.habitId, dates);
  }
  return byHabit;
}

/** Shared by the dispatcher and the delivery re-check, so both agree on what is still open. */
function stillOpen(habit: HabitRecord, logs: LogsByHabit, dateKey: string, weekStartsOn: number | null): boolean {
  return needsHabitCheckIn(
    {
      cadenceType: habit.cadenceType,
      scheduledDays: parseScheduledDaysJson(habit.scheduledDaysJson),
      startDate: habit.startDate,
      weeklyTargetCount: habit.weeklyTargetCount,
    },
    logs.get(habit.id) ?? new Map(),
    dateKey,
    weekStartsOn === 0 ? 0 : 1
  );
}

function toMinutesOfDay(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

/**
 * Matches a configured local target time (`HH:mm`) against the current 15-minute
 * cron bucket (`[windowStart, windowStart + 14]`) so each scheduled time fires
 * exactly once per day in the user's IANA timezone.
 */
export function isTimeInCurrent15MinWindow(
  targetHHmm: string,
  currentHHmm: string
): boolean {
  if (!isValidTimeHHmm(targetHHmm) || !isValidTimeHHmm(currentHHmm)) {
    return false;
  }
  const targetMins = toMinutesOfDay(targetHHmm);
  const currentMins = toMinutesOfDay(currentHHmm);
  const windowStart = Math.floor(currentMins / 15) * 15;
  return targetMins >= windowStart && targetMins < windowStart + 15;
}

/**
 * Dispatches one bounded page (`LIMIT 200`) of due habit nudges using
 * deterministic Inngest event IDs (`habit-nudge-${userId}-${dateKey}-${slot}`).
 */
export async function dispatchHabitNudgeBatch(
  params: {
    limit?: number;
    offset?: number;
    afterUserId?: string | null;
    nowMs?: number;
  } = {},
  deps: {
    habits?: HabitRepository;
    eventBus?: EventBus;
  } = {}
): Promise<{
  candidatesChecked: number;
  eventsEmitted: number;
  lastUserId: string | null;
}> {
  const limit = params.limit ?? NUDGE_BATCH_SIZE;
  const offset = params.offset ?? 0;
  const nowMs = params.nowMs ?? Date.now();
  const habitRepo = deps.habits ?? habitRepository;
  const eventBus = deps.eventBus ?? defaultEventBus;

  const candidates = await habitRepo.listNudgeUserCandidatesPage(
    limit,
    offset,
    params.afterUserId ?? null
  );
  if (candidates.length === 0) {
    return { candidatesChecked: 0, eventsEmitted: 0, lastUserId: null };
  }

  const candidateMeta = candidates.map((candidate) => ({
    candidate,
    dateKey: getLocalDateKey(nowMs, candidate.timezone),
    currentHHmm: getLocalTimeHHmm(nowMs, candidate.timezone),
  }));

  let minDateKey = candidateMeta[0]!.dateKey;
  let maxDateKey = candidateMeta[0]!.dateKey;
  const candidateIds: string[] = [];
  for (const item of candidateMeta) {
    candidateIds.push(item.candidate.userId);
    if (item.dateKey < minDateKey) minDateKey = item.dateKey;
    if (item.dateKey > maxDateKey) maxDateKey = item.dateKey;
  }

  // Batch fetch all habits & this week's logs for the entire 200-user page in 2 queries
  // (instead of 2*N = 400 sequential queries).
  const [allActiveHabits, allRecentLogs] = await Promise.all([
    habitRepo.listHabitsForUsers(candidateIds, { includeArchived: false }),
    habitRepo.listLogsForUsersInRange(candidateIds, habitCheckInLookbackStart(minDateKey), maxDateKey),
  ]);

  const habitsByUser = new Map<string, typeof allActiveHabits>();
  for (const habit of allActiveHabits) {
    const list = habitsByUser.get(habit.userId);
    if (list) list.push(habit);
    else habitsByUser.set(habit.userId, [habit]);
  }

  // Habit IDs are globally unique, so logs of every user on the page can share one map.
  const logsByHabit = groupLogsByHabit(allRecentLogs);

  const events: AppDomainEvent[] = [];

  for (const { candidate, dateKey, currentHHmm } of candidateMeta) {
    const activeHabits = habitsByUser.get(candidate.userId) ?? [];
    if (activeHabits.length === 0) continue;

    const unloggedScheduled = activeHabits.filter((habit) =>
      stillOpen(habit, logsByHabit, dateKey, candidate.weekStartsOn)
    );

    if (unloggedScheduled.length === 0) continue;

    for (const habit of unloggedScheduled) {
      if (
        habit.preferredTime &&
        isTimeInCurrent15MinWindow(habit.preferredTime, currentHHmm)
      ) {
        const slot = `pref-${habit.id}-${habit.preferredTime.replace(":", "")}`;
        const dedupKey = `habit-nudge-${candidate.userId}-${dateKey}-${slot}`;
        events.push({
          id: dedupKey,
          name: "app/habit.nudge",
          data: {
            userId: candidate.userId,
            dateKey,
            slot,
            kind: "habit_preferred",
            habitId: habit.id,
            dedupKey,
            timezone: candidate.timezone,
          },
        });
      }
    }

    if (
      candidate.eveningCheckinTime &&
      isTimeInCurrent15MinWindow(candidate.eveningCheckinTime, currentHHmm)
    ) {
      const slot = `evening-${candidate.eveningCheckinTime.replace(":", "")}`;
      const dedupKey = `habit-nudge-${candidate.userId}-${dateKey}-${slot}`;
      events.push({
        id: dedupKey,
        name: "app/habit.nudge",
        data: {
          userId: candidate.userId,
          dateKey,
          slot,
          kind: "evening_checkin",
          habitId: null,
          dedupKey,
          timezone: candidate.timezone,
        },
      });
    }
  }

  if (events.length > 0) {
    await eventBus.emit(events);
  }

  return {
    candidatesChecked: candidates.length,
    eventsEmitted: events.length,
    lastUserId: candidates[candidates.length - 1]?.userId ?? null,
  };
}

/**
 * Pure, testable habit nudge delivery orchestrator shared by
 * `deliverHabitNudgeFn` and Vitest integration tests.
 *
 * Enforces:
 * 1. DB-backed deduplication via `(userId, type = 'habit.nudge', entityId = dedupKey)`.
 * 2. Live re-verification that the target habit(s) are still active & unlogged today.
 * 3. Delivery through InApp, WebPush, and Email channels deep-linking to `/app/habits`.
 */
export async function executeHabitNudgeDelivery(
  input: HabitNudgePayload,
  deps: HabitNudgeDeliveryDeps = {}
): Promise<HabitNudgeDeliveryOutcome> {
  const habitRepo = deps.habits ?? habitRepository;
  const notifRepo = deps.notifications ?? notificationRepository;
  const inApp = deps.inAppChannel ?? defaultInAppChannel;
  const webPush = deps.webPushChannel ?? defaultWebPushChannel;
  const email = deps.emailChannel ?? defaultEmailChannel;
  const runStep =
    deps.runStep ?? (async <T>(_id: string, fn: () => Promise<T>) => fn());
  const now = deps.now ?? Date.now;

  const userActive = await runStep("verify-user-active", () =>
    habitRepo.isUserActive(input.userId)
  );
  if (!userActive) {
    return {
      status: "skipped_already_logged_or_inactive",
      dedupKey: input.dedupKey,
    };
  }

  const alreadySent = await runStep("check-nudge-dedup", async () =>
    notifRepo.hasNotificationForEntity(
      input.userId,
      "habit.nudge",
      input.dedupKey
    )
  );

  if (alreadySent) {
    return { status: "skipped_duplicate", dedupKey: input.dedupKey };
  }

  const message = await runStep("verify-unlogged-habits", async () => {
    // Retries and queue delays can carry a nudge past the user's midnight, when "time for" is no longer true.
    if (getLocalDateKey(now(), input.timezone) !== input.dateKey) return "out_of_date" as const;

    const [settings, weekLogs] = await Promise.all([
      habitRepo.getOrCreateSettings(input.userId),
      habitRepo.listLogsForRange(input.userId, habitCheckInLookbackStart(input.dateKey), input.dateKey),
    ]);
    const logs = groupLogsByHabit(weekLogs);

    if (input.kind === "habit_preferred" && input.habitId) {
      const habit = await habitRepo.getHabitForUser(input.userId, input.habitId);
      if (!habit || habit.isArchived || !stillOpen(habit, logs, input.dateKey, settings.weekStartsOn)) return null;

      return {
        title: `Habit nudge: ${habit.title}`,
        body: `Time for "${habit.title}" — check in on Folio to keep your momentum going.`,
      };
    }

    const activeHabits = await habitRepo.listHabitsForUser(input.userId, { includeArchived: false });
    const remaining = activeHabits.filter((habit) => stillOpen(habit, logs, input.dateKey, settings.weekStartsOn));

    if (remaining.length === 0) return null;

    const preview = remaining
      .slice(0, 3)
      .map((h) => h.title)
      .join(", ");
    const suffix =
      remaining.length > 3 ? ` +${remaining.length - 3} more` : "";

    return {
      title: `Evening check-in · ${remaining.length} habit${remaining.length === 1 ? "" : "s"} left`,
      body: `Still open today: ${preview}${suffix}.`,
    };
  });

  if (message === "out_of_date") {
    return { status: "skipped_out_of_date", dedupKey: input.dedupKey };
  }
  if (!message) {
    return {
      status: "skipped_already_logged_or_inactive",
      dedupKey: input.dedupKey,
    };
  }

  const payload: NotificationPayload = {
    userId: input.userId,
    type: "habit.nudge",
    deliveryKey: input.dedupKey,
    title: message.title,
    body: message.body,
    entityType: "habit_nudge",
    entityId: input.dedupKey,
    deepLink: "/app/habits",
    timezone: input.timezone,
  };

  const inAppResult = await runStep("dispatch-habit-in-app", () =>
    inApp.send(payload)
  );
  const webPushResult = await runStep("dispatch-habit-web-push", () =>
    webPush.send(payload)
  ).catch(exhaustedPushResult);
  const emailResult = await runStep("dispatch-habit-email", () =>
    email.send({ ...payload, pushDelivered: webPushResult.delivered })
  );

  return {
    status: "delivered",
    dedupKey: input.dedupKey,
    channels: [inAppResult, webPushResult, emailResult],
  };
}

/**
 * 15-minute paginated Inngest cron scanning active habit-nudge users in
 * bounded `LIMIT 200` chunks inside isolated `step.run()` calls.
 */
export const habitNudgeDispatcherFn = inngest.createFunction(
  {
    id: "habit-nudge-dispatcher",
    concurrency: { limit: INNGEST_CRON_CONCURRENCY },
    retries: 4,
    triggers: [{ cron: "*/15 * * * *" }],
  },
  async ({ event, step }) => {
    const nowMs = normalizeCronTickMs(event.ts ?? Date.now(), 15);
    let totalCandidates = 0;
    let totalEmitted = 0;
    let batchNumber = 0;
    let cursor: string | null = null;

    while (batchNumber < MAX_BATCHES_PER_INVOCATION) {
      const batchCursor: string | null = cursor;
      batchNumber += 1;

      const batchResult: {
        candidatesChecked: number;
        eventsEmitted: number;
        lastUserId: string | null;
      } = await step.run(`batch-${batchNumber}`, async () => {
        try {
          const result = await dispatchHabitNudgeBatch({
            limit: NUDGE_BATCH_SIZE,
            afterUserId: batchCursor,
            nowMs,
          });
          if (result.candidatesChecked < NUDGE_BATCH_SIZE || !result.lastUserId) {
            await defaultCronHeartbeatTracker.record("habit-nudge-dispatcher", {
              status: "ok",
              nowMs,
              summary: `checked=${totalCandidates + result.candidatesChecked}, emitted=${totalEmitted + result.eventsEmitted}`,
            });
          }
          return result;
        } catch (error) {
          await defaultCronHeartbeatTracker.record("habit-nudge-dispatcher", {
            status: "error",
            nowMs,
            summary:
              error instanceof Error
                ? error.message.slice(0, 140)
                : "Habit nudge batch failed",
          });
          throw error;
        }
      });

      totalCandidates += batchResult.candidatesChecked;
      totalEmitted += batchResult.eventsEmitted;
      cursor = batchResult.lastUserId;

      if (batchResult.candidatesChecked < NUDGE_BATCH_SIZE || !cursor) {
        break;
      }
    }

    return {
      batches: batchNumber,
      candidatesChecked: totalCandidates,
      eventsEmitted: totalEmitted,
    };
  }
);

export const deliverHabitNudgeFn = inngest.createFunction(
  {
    id: "deliver-habit-nudge",
    concurrency: { limit: INNGEST_CONCURRENCY_LIMIT },
    retries: 4,
    triggers: [habitNudgeEvent],
  },
  async ({ event, step }) => {
    return executeHabitNudgeDelivery(event.data, {
      runStep: async <T>(stepId: string, fn: () => Promise<T>): Promise<T> =>
        (await step.run(stepId, fn)) as T,
    });
  }
);
