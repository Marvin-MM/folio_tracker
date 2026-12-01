import { MIGRATIONS_DIR } from "@repo/db/migrations";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConflictError, ValidationError } from "@repo/core/dal/errors";
import { DrizzleNoteRepository } from "@repo/core/dal/note-repository";
import { DrizzleReminderRepository } from "@repo/core/dal/reminder-repository";
import { DrizzleTaskRepository } from "@repo/core/dal/task-repository";
import { createDbConnection, type DbConnection } from "@repo/db/client";
import { reminders, users } from "@repo/db/schema";
import { InMemoryEventBus } from "@repo/core/providers/event-bus";
import {
  REMINDER_HORIZON_MS,
  ReminderService,
} from "@repo/core/services/reminder-service";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("ReminderService — 14-day hybrid horizon, outbox dispatch & optimistic version locking", () => {
  let tempDir: string;
  let conn: DbConnection;
  let userId: string;
  let taskId: string;
  let noteId: string;

  beforeAll(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), "folio-reminder-test-"));
    conn = createDbConnection({ url: `file:${path.join(tempDir, "test.db")}` });
    await migrate(conn.db, {
      migrationsFolder: MIGRATIONS_DIR,
    });
    await conn.enableForeignKeys();

    const [createdUser] = await conn.db
      .insert(users)
      .values({
        name: "Horizon Tester",
        email: "horizon@folio.test",
        emailVerified: true,
        timezone: "Africa/Kampala",
      })
      .returning();
    userId = createdUser!.id;

    const taskRepo = new DrizzleTaskRepository(conn.db);
    const noteRepo = new DrizzleNoteRepository(conn.db);
    const task = await taskRepo.create({
      userId,
      title: "Renew passport",
      position: "a0",
    });
    const note = await noteRepo.create({
      userId,
      title: "Lease agreement terms",
      content: "30 day notice required",
    });
    taskId = task.id;
    noteId = note.id;
  });

  afterAll(() => {
    conn.client.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("persists <=14d reminders as 'scheduled' with deterministic event ID + stamped dispatchedAt, while >14d persists as 'pending_far'", async () => {
    const fixedNow = Date.UTC(2026, 10, 21, 10, 0, 0);
    const bus = new InMemoryEventBus();
    const remSvc = new ReminderService({
      database: conn.db,
      reminders: new DrizzleReminderRepository(conn.db),
      eventBus: bus,
      now: () => fixedNow,
    });

    // Near-horizon (3 days out) -> scheduled + event emitted + dispatchedAt stamped
    const near = await remSvc.attachReminder(userId, {
      taskId,
      noteId: null,
      remindAt: fixedNow + 3 * DAY_MS,
      timezone: "Africa/Kampala",
    });
    expect(near.status).toBe("scheduled");
    expect(near.version).toBe(1);
    expect(near.taskId).toBe(taskId);
    expect(near.noteId).toBeNull();
    expect(bus.events).toHaveLength(1);
    expect(bus.events[0]?.id).toBe(`reminder-sched-${near.id}-v1`);
    expect(bus.events[0]?.name).toBe("app/reminder.scheduled");

    const [nearDb] = await conn.db
      .select()
      .from(reminders)
      .where(eq(reminders.id, near.id));
    expect(nearDb!.dispatchedAt).toBe(fixedNow);

    bus.clear();

    // Far-horizon (20 days out) -> pending_far + ZERO Inngest event emitted
    const far = await remSvc.attachReminder(userId, {
      noteId,
      taskId: null,
      remindAt: fixedNow + 20 * DAY_MS,
      timezone: "Africa/Kampala",
    });
    expect(far.status).toBe("pending_far");
    expect(far.version).toBe(1);
    expect(far.dispatchedAt).toBeNull();
    expect(bus.events).toHaveLength(0);

    // Advance clock by 8 days so the 20-day reminder is now 12 days away (inside 14d horizon)
    const sweepNow = fixedNow + 8 * DAY_MS;
    const sweeperSvc = new ReminderService({
      database: conn.db,
      reminders: new DrizzleReminderRepository(conn.db),
      eventBus: bus,
      now: () => sweepNow,
    });

    const promotedCount = await sweeperSvc.sweepFarFutureReminders(200);
    expect(promotedCount).toBe(1);
    expect(bus.events).toHaveLength(1);
    expect(bus.events[0]).toEqual({
      id: `reminder-sched-${far.id}-v1`,
      name: "app/reminder.scheduled",
      data: {
        reminderId: far.id,
        userId,
        taskId: null,
        noteId,
        remindAt: far.remindAt,
        version: 1,
      },
    });

    const [farDb] = await conn.db
      .select()
      .from(reminders)
      .where(eq(reminders.id, far.id));
    expect(farDb!.status).toBe("scheduled");
    expect(farDb!.dispatchedAt).toBe(sweepNow);
  });

  it("increments version on reschedule/snooze and blocks stale delivery + duplicate claims", async () => {
    const fixedNow = Date.UTC(2026, 10, 21, 12, 0, 0);
    const bus = new InMemoryEventBus();
    const remSvc = new ReminderService({
      database: conn.db,
      reminders: new DrizzleReminderRepository(conn.db),
      eventBus: bus,
      now: () => fixedNow,
    });

    const created = await remSvc.attachReminder(userId, {
      taskId,
      noteId: null,
      remindAt: fixedNow + 60 * 60 * 1000,
      timezone: "Africa/Kampala",
    });
    expect(created.version).toBe(1);
    bus.clear();

    // Snooze +15m -> version increments to 2 and emits rescheduled + scheduled
    const snoozed = await remSvc.snoozeReminder(
      userId,
      created.id,
      "15m",
      "Africa/Kampala",
      1
    );
    expect(snoozed.version).toBe(2);
    expect(snoozed.status).toBe("scheduled");
    expect(snoozed.remindAt).toBe(fixedNow + 15 * 60 * 1000);
    expect(bus.events.map((e) => e.name)).toEqual([
      "app/reminder.rescheduled",
      "app/reminder.scheduled",
    ]);

    // Concurrent edit supplying stale version 1 fails with ConflictError
    await expect(
      remSvc.rescheduleReminder(userId, created.id, {
        remindAt: fixedNow + REMINDER_HORIZON_MS + DAY_MS,
        timezone: "UTC",
        expectedVersion: 1,
      })
    ).rejects.toBeInstanceOf(ConflictError);

    // Stale Inngest worker attempting to claim version 1 MUST be rejected
    const staleClaim = await remSvc.verifyAndClaimForDelivery(
      created.id,
      userId,
      1
    );
    expect(staleClaim).toBeNull();

    // Current Inngest worker claiming version 2 succeeds atomically
    const validClaim = await remSvc.verifyAndClaimForDelivery(
      created.id,
      userId,
      2
    );
    expect(validClaim).not.toBeNull();
    expect(validClaim!.status).toBe("sent");
    expect(validClaim!.sentAt).toBe(fixedNow);

    // Duplicate retry of version 2 MUST be rejected (idempotent — zero double-send)
    const duplicateClaim = await remSvc.verifyAndClaimForDelivery(
      created.id,
      userId,
      2
    );
    expect(duplicateClaim).toBeNull();
  });

  it("rejects past reminder timestamps on attach and reschedule while tolerating brief clock skew", async () => {
    const fixedNow = Date.UTC(2026, 11, 1, 10, 0, 0);
    const bus = new InMemoryEventBus();
    const remSvc = new ReminderService({
      database: conn.db,
      eventBus: bus,
      now: () => fixedNow,
    });

    // 1 year in the past is rejected
    await expect(
      remSvc.attachReminder(userId, {
        taskId,
        remindAt: fixedNow - 365 * DAY_MS,
        timezone: "UTC",
      })
    ).rejects.toBeInstanceOf(ValidationError);

    // 5 minutes in the past is rejected
    await expect(
      remSvc.attachReminder(userId, {
        noteId,
        remindAt: fixedNow - 5 * 60 * 1000,
        timezone: "UTC",
      })
    ).rejects.toBeInstanceOf(ValidationError);

    // Within 60s skew tolerance succeeds
    const nearNow = await remSvc.attachReminder(userId, {
      taskId,
      remindAt: fixedNow - 15_000,
      timezone: "UTC",
    });
    expect(nearNow.status).toBe("scheduled");

    // Rescheduling an existing reminder into the past is rejected
    await expect(
      remSvc.rescheduleReminder(userId, nearNow.id, {
        remindAt: fixedNow - DAY_MS,
        timezone: "UTC",
        expectedVersion: nearNow.version,
      })
    ).rejects.toBeInstanceOf(ValidationError);
  });
});
