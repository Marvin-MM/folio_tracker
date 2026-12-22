import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { ulid } from "ulidx";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDbConnection, type DbConnection } from "@repo/db/client";
import { MIGRATIONS_DIR } from "@repo/db/migrations";
import {
  habitLogs,
  habits,
  habitTrackerSettings,
  notifications,
  projects,
  pushSubscriptions,
  systemNudgeLogs,
  tasks,
  userNudgePreferences,
  users,
} from "@repo/db/schema";
import { RateLimitError } from "@repo/core/dal/errors";
import { DrizzleNudgeRepository } from "@repo/core/dal/nudge-repository";
import { InMemoryActivityTracker } from "@repo/core/providers/activity-tracker";
import type {
  NotificationChannel,
  NotificationDispatchResult,
  NotificationPayload,
} from "@repo/core/providers/notification-channel";
import { InMemoryRateLimiter } from "@repo/core/providers/redis/rate-limiter";
import { SystemNudgeService } from "@repo/core/services/system-nudge-service";

describe("SystemNudgeService integration, concurrency & strict push-only isolation", () => {
  let tempDir: string;
  let conn: DbConnection;
  let repo: DrizzleNudgeRepository;

  const fixedNowMs = Date.parse("2026-12-07T18:00:00.000Z");

  beforeAll(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), "folio-nudge-test-"));
    conn = createDbConnection({
      url: `file:${path.join(tempDir, "test.db")}`,
    });
    await migrate(conn.db, { migrationsFolder: MIGRATIONS_DIR });
    repo = new DrizzleNudgeRepository(conn.db);
  });

  afterAll(() => {
    conn.client.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await conn.db.delete(systemNudgeLogs);
    await conn.db.delete(userNudgePreferences);
    await conn.db.delete(pushSubscriptions);
    await conn.db.delete(notifications);
    await conn.db.delete(habitTrackerSettings);
    await conn.db.delete(habits);
    await conn.db.delete(tasks);
    await conn.db.delete(projects);
    await conn.db.delete(users);
  });

  async function seedUser(opts: {
    email: string;
    timezone?: string;
    withPush?: boolean;
    withHabit?: boolean;
    eveningCheckinTime?: string | null;
  }) {
    const id = ulid();
    await conn.db.insert(users).values({
      id,
      name: "Test User",
      email: opts.email,
      emailVerified: true,
      timezone: opts.timezone ?? "UTC",
      role: "user",
    });

    if (opts.withPush) {
      await conn.db.insert(pushSubscriptions).values({
        userId: id,
        endpoint: `https://push.example.com/${id}`,
        p256dh: "p256dh-key",
        auth: "auth-key",
      });
    }

    if (opts.withHabit) {
      await conn.db.insert(habits).values({
        userId: id,
        title: "Read 20 Minutes",
        cadenceType: "daily",
        startDate: "2026-12-01",
      });
    }

    if (opts.eveningCheckinTime) {
      await conn.db.insert(habitTrackerSettings).values({
        userId: id,
        eveningCheckinTime: opts.eveningCheckinTime,
      });
    }

    return id;
  }

  function makePushSpy(delivered = true) {
    const payloads: NotificationPayload[] = [];
    const send = vi.fn(
      async (payload: NotificationPayload): Promise<NotificationDispatchResult> => {
        payloads.push(payload);
        // Simulate realistic async network latency to expose concurrency races
        await new Promise((r) => setTimeout(r, 10));
        return {
          channel: "web_push",
          delivered,
          detail: delivered ? "Accepted" : "410 Gone",
        };
      }
    );
    const channel: NotificationChannel = { name: "web_push", send };
    return { channel, send, payloads };
  }

  it("skips users with 0 push subscriptions and never writes to in-app notifications table", async () => {
    const userId = await seedUser({
      email: "nopush@example.com",
      withPush: false,
      withHabit: true,
    });
    const push = makePushSpy(true);
    const service = new SystemNudgeService({
      repo,
      webPushChannel: push.channel,
      activityTracker: new InMemoryActivityTracker(() => fixedNowMs),
      rateLimiter: new InMemoryRateLimiter({ now: () => fixedNowMs }),
      now: () => fixedNowMs,
    });

    const result = await service.dispatchForUser(userId, { nowMs: fixedNowMs });
    expect(result).toMatchObject({
      status: "skipped",
      reason: "no_push_subscription",
    });
    expect(push.send).not.toHaveBeenCalled();

    const bellRows = await conn.db.select().from(notifications);
    expect(bellRows).toHaveLength(0);
  });

  it("suppresses system nudge when explicit eveningCheckinTime overlaps scheduled habits today", async () => {
    const userId = await seedUser({
      email: "overlap@example.com",
      withPush: true,
      withHabit: true,
      eveningCheckinTime: "21:00",
    });
    const push = makePushSpy(true);
    const service = new SystemNudgeService({
      repo,
      webPushChannel: push.channel,
      activityTracker: new InMemoryActivityTracker(() => fixedNowMs),
      now: () => fixedNowMs,
    });

    const result = await service.dispatchForUser(userId, { nowMs: fixedNowMs });
    expect(result).toMatchObject({
      status: "skipped",
      reason: "explicit_evening_checkin_overlap",
    });
    expect(push.send).not.toHaveBeenCalled();
  });

  it("guarantees strictly ONE push and ONE system_nudge_logs row under concurrent dispatchForUser races", async () => {
    const userId = await seedUser({
      email: "race@example.com",
      withPush: true,
      withHabit: true,
    });
    const push = makePushSpy(true);
    const service = new SystemNudgeService({
      repo,
      webPushChannel: push.channel,
      activityTracker: new InMemoryActivityTracker(() => fixedNowMs),
      now: () => fixedNowMs,
    });

    const [r1, r2] = await Promise.all([
      service.dispatchForUser(userId, { nowMs: fixedNowMs }),
      service.dispatchForUser(userId, { nowMs: fixedNowMs }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual(["already_claimed", "delivered"]);
    expect(push.send).toHaveBeenCalledTimes(1);
    expect(push.payloads[0]?.tag).toBe("daily-nudge");
    expect(push.payloads[0]?.url).toContain("nudgeId=");

    const logs = await conn.db
      .select()
      .from(systemNudgeLogs)
      .where(eq(systemNudgeLogs.userId, userId));
    expect(logs).toHaveLength(1);
    expect(logs[0]?.deliveryStatus).toBe("delivered");

    // In-app notifications bell must remain strictly untouched
    const bellRows = await conn.db.select().from(notifications);
    expect(bellRows).toHaveLength(0);

    // Backoff state incremented to streak 1 (+20h)
    const prefs = await repo.getUserPreferences(userId);
    expect(prefs?.ignoredStreak).toBe(1);
    expect(prefs?.nextEligibleAt).toBe(fixedNowMs + 20 * 60 * 60 * 1000);
    expect(prefs?.autoPausedAt).toBeNull();
  });

  it("marks failed_expired and does NOT increment ignoredStreak when all push endpoints expire", async () => {
    const userId = await seedUser({
      email: "expired@example.com",
      withPush: true,
      withHabit: true,
    });
    await repo.ensureUserPreferences(userId);
    const push = makePushSpy(false);
    const service = new SystemNudgeService({
      repo,
      webPushChannel: push.channel,
      activityTracker: new InMemoryActivityTracker(() => fixedNowMs),
      now: () => fixedNowMs,
    });

    const result = await service.dispatchForUser(userId, { nowMs: fixedNowMs });
    expect(result.status).toBe("failed_expired");

    const logs = await conn.db
      .select()
      .from(systemNudgeLogs)
      .where(eq(systemNudgeLogs.userId, userId));
    expect(logs).toHaveLength(1);
    expect(logs[0]?.deliveryStatus).toBe("failed_expired");

    const prefs = await repo.getUserPreferences(userId);
    expect(prefs?.ignoredStreak).toBe(0);
    expect(prefs?.nextEligibleAt).toBeNull();
  });

  it("recordUserReturn resets ignoredStreak and autoPausedAt WITHOUT flipping manual enabled = false", async () => {
    const userId = await seedUser({
      email: "optout@example.com",
      withPush: true,
    });
    await conn.db.insert(userNudgePreferences).values({
      userId,
      enabled: false,
      ignoredStreak: 9,
      nextEligibleAt: null,
      autoPausedAt: fixedNowMs - 10_000,
      updatedAt: fixedNowMs - 10_000,
    });

    const service = new SystemNudgeService({
      repo,
      webPushChannel: makePushSpy(true).channel,
      activityTracker: new InMemoryActivityTracker(() => fixedNowMs),
      now: () => fixedNowMs,
    });

    const updated = await service.recordUserReturn(userId);
    expect(updated).toBe(true);

    const prefs = await repo.getUserPreferences(userId);
    expect(prefs?.ignoredStreak).toBe(0);
    expect(prefs?.nextEligibleAt).toBeNull();
    expect(prefs?.autoPausedAt).toBeNull();
    // Crucial invariant: manual opt-out MUST stay false
    expect(prefs?.enabled).toBe(false);
  });

  it("ensureUserPreferences defaults enabled = true on first enroll and preserves enabled = false on re-enroll", async () => {
    const userId = await seedUser({
      email: "reenroll@example.com",
      withPush: true,
    });

    const first = await repo.ensureUserPreferences(userId);
    expect(first.enabled).toBe(true);

    await repo.updateUserPreferences(userId, { enabled: false }, fixedNowMs);

    const afterReEnroll = await repo.ensureUserPreferences(userId);
    expect(afterReEnroll.enabled).toBe(false);
  });

  it("rate-limits sendTestSystemNudge (5 / 5 min) and never writes to system_nudge_logs", async () => {
    const userId = await seedUser({
      email: "testpush@example.com",
      withPush: true,
      withHabit: true,
    });
    const push = makePushSpy(true);
    const service = new SystemNudgeService({
      repo,
      webPushChannel: push.channel,
      activityTracker: new InMemoryActivityTracker(() => fixedNowMs),
      rateLimiter: new InMemoryRateLimiter({ now: () => fixedNowMs }),
      now: () => fixedNowMs,
    });

    for (let i = 0; i < 5; i++) {
      const out = await service.sendTestSystemNudge(userId);
      expect(out.result.delivered).toBe(true);
    }

    await expect(service.sendTestSystemNudge(userId)).rejects.toBeInstanceOf(
      RateLimitError
    );

    const logs = await conn.db.select().from(systemNudgeLogs);
    expect(logs).toHaveLength(0);
  });

  it("returns anonymized dry-run aggregates with zero PII or workspace titles", async () => {
    const userId = await seedUser({
      email: "pii@example.com",
      withPush: true,
      withHabit: true,
    });
    await conn.db.insert(tasks).values({
      userId,
      title: "TOP_SECRET_ACQUISITION_PLAN",
      status: "todo",
      dueAt: fixedNowMs,
    });

    const service = new SystemNudgeService({
      repo,
      webPushChannel: makePushSpy(true).channel,
      activityTracker: new InMemoryActivityTracker(() => fixedNowMs),
      now: () => fixedNowMs - 5 * 60 * 1000, // 17:55 UTC -> next tick 18:00 UTC
    });

    const dryRun = await service.runAdminDryRun();
    expect(dryRun.totalPushUsers).toBe(1);
    expect(dryRun.eligibleNextTick).toBe(1);

    const serialized = JSON.stringify(dryRun);
    expect(serialized).not.toContain("pii@example.com");
    expect(serialized).not.toContain("TOP_SECRET_ACQUISITION_PLAN");
    expect(serialized).not.toContain("Read 20 Minutes");
    expect(serialized).not.toContain(userId);
  });

  it("pre-filters off-hour users in dispatchBatchPage without calling loadUserNudgeContext", async () => {
    // At 18:00 UTC, an America/New_York (EST UTC-5 -> 13:00) user with smart default (9/18) is off-hour
    await seedUser({
      email: "offhour@example.com",
      timezone: "America/New_York",
      withPush: true,
      withHabit: true,
    });
    const loadSpy = vi.spyOn(repo, "loadUserNudgeContext");
    const push = makePushSpy(true);
    const service = new SystemNudgeService({
      repo,
      webPushChannel: push.channel,
      activityTracker: new InMemoryActivityTracker(() => fixedNowMs),
      now: () => fixedNowMs,
    });

    const batch = await service.dispatchBatchPage({ nowMs: fixedNowMs });
    expect(batch.candidatesChecked).toBe(1);
    expect(batch.skipped).toBe(1);
    expect(batch.skippedByReason).toEqual({ hour_mismatch: 1 });
    expect(batch.delivered).toBe(0);
    expect(loadSpy).not.toHaveBeenCalled();
    loadSpy.mockRestore();
  });

  it("does not nag about a habit already explicitly logged as missed today", async () => {
    const userId = await seedUser({
      email: "missed@example.com",
      withPush: true,
      withHabit: true,
    });
    const [habit] = await conn.db
      .select({ id: habits.id })
      .from(habits)
      .where(eq(habits.userId, userId));
    await conn.db.insert(habitLogs).values({
      habitId: habit!.id,
      userId,
      dateKey: "2026-12-07",
      status: "missed",
    });

    const context = await repo.loadUserNudgeContext(userId, fixedNowMs);
    expect(context?.snapshot.habits.scheduledTodayCount).toBe(1);
    expect(context?.snapshot.habits.remainingTodayCount).toBe(0);
    expect(context?.snapshot.habits.doneTodayCount).toBe(0);
  });

  it("stops counting a weekly-target habit once this week's target is met", async () => {
    const userId = await seedUser({ email: "weekly@example.com", withPush: true });
    // 2026-12-07 is a Monday, so use the Thursday of that week.
    const thursday = Date.parse("2026-12-10T18:00:00.000Z");
    const [gym] = await conn.db.insert(habits).values({
      userId, title: "Gym", cadenceType: "weekly_target", weeklyTargetCount: 2, startDate: "2026-11-01",
    }).returning();
    await conn.db.insert(habitLogs).values([
      { userId, habitId: gym!.id, dateKey: "2026-12-05", status: "done" },
      { userId, habitId: gym!.id, dateKey: "2026-12-07", status: "done" },
    ]);
    // Saturday's log belongs to last week: one of two is done, so it still needs a check-in.
    expect((await repo.loadUserNudgeContext(userId, thursday))?.snapshot.habits)
      .toMatchObject({ remainingTodayCount: 1, topRemainingHabitTitle: "Gym" });

    await conn.db.insert(habitLogs).values({ userId, habitId: gym!.id, dateKey: "2026-12-09", status: "done" });
    expect((await repo.loadUserNudgeContext(userId, thursday))?.snapshot.habits)
      .toMatchObject({ totalActiveCount: 1, scheduledTodayCount: 0, remainingTodayCount: 0, topRemainingHabitTitle: null });
  });

  it("counts due tasks in step with the Today page, however large the workspace is", async () => {
    const userId = await seedUser({ email: "busy@example.com", withPush: true });
    const teammateId = await seedUser({ email: "teammate@example.com" });
    const dayMs = 24 * 60 * 60 * 1000;
    const [left] = await conn.db.insert(projects).values({ ownerId: teammateId, name: "Left project" }).returning();
    const row = (title: string, extra: Partial<typeof tasks.$inferInsert> = {}) => ({ userId, title, position: "a0", ...extra });
    await conn.db.insert(tasks).values([
      // 260 undated or finished tasks used to push the due ones out of the 200-row window.
      ...Array.from({ length: 260 }, (_, index) => row(`Someday ${index}`, index % 2 ? { status: "done", completedAt: fixedNowMs - 3 * dayMs } : {})),
      row("Pay rent", { dueAt: fixedNowMs - 2 * dayMs, priority: "high" }),
      row("Call bank", { dueAt: fixedNowMs + 60_000 }),
      row("Finished today", { status: "done", completedAt: fixedNowMs - 60_000 }),
      row("In a project I left", { projectId: left!.id, dueAt: fixedNowMs - dayMs, priority: "high" }),
    ]);
    const context = await repo.loadUserNudgeContext(userId, fixedNowMs);
    expect(context?.snapshot.tasks).toEqual({
      totalOpenCount: 132, dueTodayCount: 1, overdueCount: 1, completedTodayCount: 1, topTaskTitle: "Pay rent",
    });
  });

  it("does not use up the day when push is unavailable on our side", async () => {
    const userId = await seedUser({ email: "skipped@example.com", withPush: true, withHabit: true });
    const unavailable: NotificationChannel = {
      name: "web_push",
      send: async () => ({ channel: "web_push", delivered: false, skipped: true, detail: "VAPID keys not configured." }),
    };
    const build = (webPushChannel: NotificationChannel) => new SystemNudgeService({
      repo, webPushChannel, activityTracker: new InMemoryActivityTracker(() => fixedNowMs),
      rateLimiter: new InMemoryRateLimiter({ now: () => fixedNowMs }), now: () => fixedNowMs,
    });
    expect((await build(unavailable).dispatchForUser(userId)).status).toBe("transient_error");
    expect(await conn.db.select().from(systemNudgeLogs)).toHaveLength(0);
    expect((await build(makePushSpy(true).channel).dispatchForUser(userId)).status).toBe("delivered");
  });

  it("releases transient claimed slot on push network error so a later hourly tick retries cleanly", async () => {
    const userId = await seedUser({
      email: "transient@example.com",
      withPush: true,
      withHabit: true,
    });
    let shouldThrow = true;
    const send = vi.fn(async (): Promise<NotificationDispatchResult> => {
      if (shouldThrow) throw new Error("Transient 503 push failure");
      return { channel: "web_push", delivered: true, detail: "Accepted" };
    });
    const service = new SystemNudgeService({
      repo,
      webPushChannel: { name: "web_push", send },
      activityTracker: new InMemoryActivityTracker(() => fixedNowMs),
      now: () => fixedNowMs,
    });

    const first = await service.dispatchForUser(userId, { nowMs: fixedNowMs });
    expect(first.status).toBe("transient_error");

    // Claimed row was released so 19:00 catch-up tick delivers cleanly
    shouldThrow = false;
    const retryMs = fixedNowMs + 60 * 60 * 1000;
    const second = await service.dispatchForUser(userId, { nowMs: retryMs });
    expect(second.status).toBe("delivered");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("pre-filters already-nudged users in dispatchBatchPage and exposes accurate delivery status & pipeline diagnostics", async () => {
    const userId = await seedUser({
      email: "status@example.com",
      withPush: true,
      withHabit: true,
    });
    const push = makePushSpy(true);
    const service = new SystemNudgeService({
      repo,
      webPushChannel: push.channel,
      activityTracker: new InMemoryActivityTracker(() => fixedNowMs),
      now: () => fixedNowMs,
    });

    const beforeStatus = await service.getUserDeliveryStatus(userId);
    expect(beforeStatus.eligibleNow).toBe(true);
    expect(beforeStatus.targetLocalHour).toBe(18);

    const batch1 = await service.dispatchBatchPage({ nowMs: fixedNowMs });
    expect(batch1.delivered).toBe(1);

    const loadSpy = vi.spyOn(repo, "loadUserNudgeContext");
    const batch2 = await service.dispatchBatchPage({
      nowMs: fixedNowMs + 60 * 60 * 1000,
    });
    expect(batch2.delivered).toBe(0);
    expect(batch2.skipped).toBe(1);
    expect(batch2.skippedByReason).toEqual({ already_sent_today: 1 });
    expect(loadSpy).not.toHaveBeenCalled();
    loadSpy.mockRestore();

    const afterStatus = await service.getUserDeliveryStatus(userId);
    expect(afterStatus.eligibleNow).toBe(false);
    expect(afterStatus.reason).toBe("already_sent_today");
    expect(afterStatus.deliveredTodayAt).toBe(fixedNowMs);

    const diagnostics = await service.getAdminPipelineDiagnostics();
    expect(diagnostics.reminders.activePushSubscriptionsCount).toBe(1);
    expect(diagnostics.cronHeartbeats.length).toBeGreaterThanOrEqual(4);
    expect(diagnostics.syncHealth.state).toBe("never_synced");

    // Live Upstash Redis probe marks Redis healthy with measured latency
    const healthyService = new SystemNudgeService({
      repo,
      webPushChannel: push.channel,
      activityTracker: new InMemoryActivityTracker(() => fixedNowMs),
      redisBackendResolver: () => ({
        kind: "upstash",
        client: { ping: async () => "PONG" } as never,
      }),
      now: () => fixedNowMs,
    });
    const healthyDiag = await healthyService.getAdminPipelineDiagnostics();
    expect(healthyDiag.redisBackend).toBe("upstash");
    expect(healthyDiag.redisStatus).toBe("healthy");
    expect(typeof healthyDiag.redisLatencyMs).toBe("number");

    // Failing Upstash ping surfaces degraded cleanly
    const degradedService = new SystemNudgeService({
      repo,
      webPushChannel: push.channel,
      activityTracker: new InMemoryActivityTracker(() => fixedNowMs),
      redisBackendResolver: () => ({
        kind: "upstash",
        client: {
          ping: async () => {
            throw new Error("Connection refused");
          },
        } as never,
      }),
      now: () => fixedNowMs,
    });
    const degradedDiag = await degradedService.getAdminPipelineDiagnostics();
    expect(degradedDiag.redisBackend).toBe("upstash");
    expect(degradedDiag.redisStatus).toBe("degraded");
    expect(degradedDiag.redisLatencyMs).toBeNull();
  });
});
