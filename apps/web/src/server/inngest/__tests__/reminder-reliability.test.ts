import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDbConnection, type DbConnection } from "@repo/db/client";
import { MIGRATIONS_DIR } from "@repo/db/migrations";
import { habitLogs, habits, habitTrackerSettings, projectMembers, projects, reminders, tasks, users } from "@repo/db/schema";
import { DrizzleHabitRepository } from "@repo/core/dal/habits";
import { DrizzleNotificationRepository } from "@repo/core/dal/notification-repository";
import { DrizzleReminderRepository } from "@repo/core/dal/reminder-repository";
import { InMemoryEventBus } from "@repo/core/providers/event-bus";
import type { NotificationChannel, NotificationPayload } from "@repo/core/providers/notification-channel";
import { ReminderService } from "@repo/core/services/reminder-service";
import { dispatchHabitNudgeBatch, executeHabitNudgeDelivery } from "../habit-reminders";
import { executeScheduledReminderDelivery } from "../functions/schedule-reminder";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

describe("reminder and habit nudge reliability", () => {
  let dir: string;
  let conn: DbConnection;
  let userId: string;
  let sent: NotificationPayload[];
  const channel = (name: string): NotificationChannel => ({
    name, send: async (payload) => { sent.push(payload); return { channel: name, delivered: true, detail: "ok" }; },
  });

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "folio-reliability-"));
    conn = createDbConnection({ url: `file:${path.join(dir, "test.db")}` });
    await migrate(conn.db, { migrationsFolder: MIGRATIONS_DIR });
    await conn.enableForeignKeys();
  });
  afterAll(() => { conn.client.close(); rmSync(dir, { recursive: true, force: true }); });
  beforeEach(async () => {
    sent = [];
    for (const table of [reminders, habitLogs, habits, habitTrackerSettings, tasks, projectMembers, projects, users]) await conn.db.delete(table);
    const [user] = await conn.db.insert(users).values({ name: "Mira", email: "mira@folio.test", emailVerified: true, timezone: "Africa/Kampala" }).returning();
    userId = user!.id;
  });

  const task = async (extra: Partial<typeof tasks.$inferInsert> = {}) =>
    (await conn.db.insert(tasks).values({ userId, title: "Renew passport", position: "a0", ...extra }).returning())[0]!;
  const service = (bus: InMemoryEventBus, now: () => number) =>
    new ReminderService({ database: conn.db, reminders: new DrizzleReminderRepository(conn.db), eventBus: bus, now });
  const deliver = (row: typeof reminders.$inferSelect, now: number) => executeScheduledReminderDelivery(
    { reminderId: row.id, userId: row.userId, taskId: row.taskId, noteId: row.noteId, remindAt: row.remindAt, version: row.version },
    {
      database: conn.db, reminders: new DrizzleReminderRepository(conn.db), reminderService: service(new InMemoryEventBus(), () => now),
      inAppChannel: channel("in_app"), webPushChannel: channel("web_push"), emailChannel: channel("email"),
    },
  );
  const stored = async (id: string) => (await conn.db.select().from(reminders).where(eq(reminders.id, id)))[0]!;

  describe("task reminders", () => {
    it.each(["done", "archived"] as const)("stays quiet for a task a teammate already marked %s", async (status) => {
      const now = Date.UTC(2026, 11, 7, 9);
      const [teammate] = await conn.db.insert(users).values({ name: "Teo", email: "teo@folio.test", emailVerified: true, timezone: "UTC" }).returning();
      const [project] = await conn.db.insert(projects).values({ ownerId: userId, name: "Launch" }).returning();
      await conn.db.insert(projectMembers).values([{ projectId: project!.id, userId, role: "owner" }, { projectId: project!.id, userId: teammate!.id, role: "editor" }]);
      const shared = await task({ projectId: project!.id });
      const reminder = await service(new InMemoryEventBus(), () => now).attachReminder(teammate!.id, { taskId: shared.id, remindAt: now + HOUR, timezone: "UTC" });
      await conn.db.update(tasks).set({ status }).where(eq(tasks.id, shared.id));

      expect((await deliver(reminder, now + HOUR)).status).toBe("cancelled_target_closed");
      expect(sent).toEqual([]);
      expect((await stored(reminder.id)).status).toBe("cancelled");
    });

    it("recovers a reminder whose scheduled run was lost, exactly once", async () => {
      let now = Date.UTC(2026, 11, 7, 9);
      const bus = new InMemoryEventBus();
      const reminderService = service(bus, () => now);
      const reminder = await reminderService.attachReminder(userId, { taskId: (await task()).id, remindAt: now + HOUR, timezone: "UTC" });
      bus.clear();

      // Just due: the normal run may still be on its way, so nothing is resent.
      now = reminder.remindAt + 5 * MINUTE;
      expect(await reminderService.recoverOverdueBatch()).toBe(0);

      now = reminder.remindAt + 16 * MINUTE;
      expect(await reminderService.recoverOverdueBatch()).toBe(1);
      const [event] = bus.events;
      expect(event).toMatchObject({ name: "app/reminder.scheduled", data: { reminderId: reminder.id, version: reminder.version } });
      // A fresh ID: the original one was already used and would be ignored as a duplicate.
      expect(event!.id).not.toBe(`reminder-sched-${reminder.id}-v${reminder.version}`);

      expect((await deliver(await stored(reminder.id), now)).status).toBe("delivered");
      expect((await deliver(reminder, now)).status).toBe("skipped_stale_or_cancelled");
      expect(sent).toHaveLength(3);
      bus.clear();
      expect(await reminderService.recoverOverdueBatch()).toBe(0);
    });

    it("does not resurrect reminders that are days old", async () => {
      let now = Date.UTC(2026, 11, 7, 9);
      const bus = new InMemoryEventBus();
      const reminderService = service(bus, () => now);
      await reminderService.attachReminder(userId, { taskId: (await task()).id, remindAt: now + HOUR, timezone: "UTC" });
      bus.clear();
      now += 4 * 24 * HOUR;
      expect(await reminderService.recoverOverdueBatch()).toBe(0);
      expect(bus.events).toEqual([]);
    });
  });

  describe("habit nudges", () => {
    // Thursday 10 December 2026, 18:00 in Kampala.
    const now = Date.UTC(2026, 11, 10, 15);
    const habitRepo = () => new DrizzleHabitRepository(conn.db);
    const gym = async (doneOn: string[]) => {
      const [habit] = await conn.db.insert(habits).values({
        userId, title: "Gym", cadenceType: "weekly_target", weeklyTargetCount: 2, startDate: "2026-11-01", preferredTime: "18:05",
      }).returning();
      if (doneOn.length) await conn.db.insert(habitLogs).values(doneOn.map((dateKey) => ({ userId, habitId: habit!.id, dateKey, status: "done" as const })));
      return habit!;
    };
    const dispatch = async () => {
      const bus = new InMemoryEventBus();
      await dispatchHabitNudgeBatch({ nowMs: now }, { habits: habitRepo(), eventBus: bus });
      return bus.events.flatMap((event) => (event.name === "app/habit.nudge" ? [event.data] : []));
    };
    const deliverHabit = (data: Awaited<ReturnType<typeof dispatch>>[number], nowMs = now) => executeHabitNudgeDelivery(data, {
      habits: habitRepo(), notifications: new DrizzleNotificationRepository(conn.db), now: () => nowMs,
      inAppChannel: channel("in_app"), webPushChannel: channel("web_push"), emailChannel: channel("email"),
    });

    it("leaves a weekly habit alone once this week's target is met", async () => {
      await conn.db.insert(habitTrackerSettings).values({ userId, eveningCheckinTime: "18:10" });
      await gym(["2026-12-07", "2026-12-09"]);
      expect(await dispatch()).toEqual([]);
    });

    it("still reminds when last week was full but this week is not", async () => {
      await gym(["2026-12-04", "2026-12-05", "2026-12-07"]);
      const [nudge] = await dispatch();
      expect(nudge).toMatchObject({ kind: "habit_preferred" });
      expect((await deliverHabit(nudge!)).status).toBe("delivered");
    });

    it("rechecks the weekly target at delivery time", async () => {
      const habit = await gym(["2026-12-07"]);
      const [nudge] = await dispatch();
      await conn.db.insert(habitLogs).values({ userId, habitId: habit.id, dateKey: "2026-12-08", status: "done" });
      expect((await deliverHabit(nudge!)).status).toBe("skipped_already_logged_or_inactive");
      expect(sent).toEqual([]);
    });

    it("never delivers yesterday's nudge after midnight", async () => {
      await gym([]);
      const [nudge] = await dispatch();
      expect((await deliverHabit(nudge!, now + 7 * HOUR)).status).toBe("skipped_out_of_date");
      expect(sent).toEqual([]);
    });
  });
});
