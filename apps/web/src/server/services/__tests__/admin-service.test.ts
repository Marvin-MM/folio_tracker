import { MIGRATIONS_DIR } from "@repo/db/migrations";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DrizzleAdminRepository } from "@repo/core/dal/admin-repository";
import { ForbiddenError, ValidationError } from "@repo/core/dal/errors";
import { createDbConnection, type DbConnection } from "@repo/db/client";
import {
  adminAuditLogs,
  habitLogs,
  habitMonitorRequests,
  habits,
  notes,
  notificationOutbox,
  projectInvitations,
  projectMembers,
  projects,
  reminders,
  sessions,
  tasks,
  users,
  verifications,
} from "@repo/db/schema";
import { webPushTransport } from "@repo/core/providers/channels/web-push-notification-channel";
import { InMemoryEventBus } from "@repo/core/providers/event-bus";
import {
  TRACKED_CRON_JOBS,
  type CronHeartbeatTrackerPort,
} from "@repo/core/providers/cron-heartbeat";
import { enqueueNotification } from "@repo/core/services/notification-outbox";
import { AdminService } from "@/server/services/admin-service";

describe("AdminService KPIs, diagnostics, user controls & audited actions", () => {
  let tempDir: string;
  let conn: DbConnection;
  let repo: DrizzleAdminRepository;
  let service: AdminService;
  const mockReconcile = vi.fn(async () => 3);

  beforeAll(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), "folio-admin-service-"));
    const dbUrl = `file:${path.join(tempDir, "test.db")}`;
    conn = createDbConnection({ url: dbUrl });
    await migrate(conn.db, {
      migrationsFolder: MIGRATIONS_DIR,
    });

    repo = new DrizzleAdminRepository(conn.db);
    service = new AdminService(repo, conn.db, {
      reconcileUndispatchedBatch: mockReconcile,
    });

    const now = Date.now();
    const nowDate = new Date(now);
    const pastDate = new Date(now - 3_600_000);
    const futureDate = new Date(now + 86_400_000);

    await conn.db.insert(users).values([
      {
        id: "u-admin",
        name: "Platform Admin",
        email: "admin@folio.test",
        emailVerified: true,
        role: "admin",
        isSuspended: false,
        timezone: "UTC",
        emailRemindersEnabled: true,
        createdAt: nowDate,
        updatedAt: nowDate,
      },
      {
        id: "u-admin-2",
        name: "Co-Admin",
        email: "coadmin@folio.test",
        emailVerified: true,
        role: "admin",
        isSuspended: false,
        timezone: "UTC",
        emailRemindersEnabled: true,
        createdAt: nowDate,
        updatedAt: nowDate,
      },
      {
        id: "u-member",
        name: "Jordan Member",
        email: "jordan@folio.test",
        emailVerified: true,
        role: "user",
        isSuspended: false,
        timezone: "America/New_York",
        emailRemindersEnabled: true,
        createdAt: nowDate,
        updatedAt: nowDate,
      },
    ]);

    await conn.db.insert(sessions).values([
      {
        id: "s-member-active",
        userId: "u-member",
        token: "tok-member-active",
        expiresAt: futureDate,
        createdAt: nowDate,
        updatedAt: nowDate,
      },
      {
        id: "s-member-expired",
        userId: "u-member",
        token: "tok-member-expired",
        expiresAt: pastDate,
        createdAt: pastDate,
        updatedAt: pastDate,
      },
    ]);

    await conn.db.insert(verifications).values({
      id: "v-expired",
      identifier: "jordan@folio.test",
      value: "expired-token",
      expiresAt: pastDate,
      createdAt: pastDate,
      updatedAt: pastDate,
    });

    await conn.db.insert(projects).values({
      id: "p-shared",
      ownerId: "u-admin",
      name: "Launch Ops",
      colorToken: "collab",
      isArchived: false,
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(projectMembers).values([
      { projectId: "p-shared", userId: "u-admin", role: "owner", joinedAt: now },
      { projectId: "p-shared", userId: "u-member", role: "editor", joinedAt: now },
    ]);

    await conn.db.insert(projectInvitations).values({
      id: "inv-expired",
      projectId: "p-shared",
      invitedById: "u-admin",
      email: "late@folio.test",
      role: "viewer",
      tokenHash: "hash-expired-1",
      status: "pending",
      expiresAt: now - 10_000,
      createdAt: now - 20_000,
    });

    await conn.db.insert(habitMonitorRequests).values({
      id: "hmr-expired",
      ownerId: "u-admin",
      targetEmail: "monitor@folio.test",
      scope: "all",
      selectedHabitIdsJson: "[]",
      status: "pending",
      expiresAt: now - 10_000,
      createdAt: now - 20_000,
    });

    await conn.db.insert(tasks).values({
      id: "t-done",
      userId: "u-member",
      projectId: "p-shared",
      title: "Ship release",
      status: "done",
      priority: "high",
      position: "a0",
      completedAt: now,
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(notes).values({
      id: "n-pinned",
      userId: "u-member",
      title: "Architecture Runbook",
      content: "Private note body",
      tagsJson: '["ops"]',
      isPinned: true,
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(habits).values({
      id: "h-daily",
      userId: "u-member",
      title: "Deep Work",
      cadenceType: "daily",
      scheduledDaysJson: "[0,1,2,3,4,5,6]",
      startDate: "2026-11-20",
      autoSyncDailyTask: false,
      position: "a0",
      isArchived: false,
      createdAt: now,
      updatedAt: now,
    });

    await conn.db.insert(habitLogs).values({
      id: "hl-1",
      habitId: "h-daily",
      userId: "u-member",
      dateKey: "2026-11-24",
      status: "done",
      loggedAt: now,
      isBackfilledLate: false,
    });

    await conn.db.insert(reminders).values({
      id: "rem-backlog",
      userId: "u-member",
      taskId: "t-done",
      remindAt: now + 3_600_000,
      timezone: "UTC",
      status: "scheduled",
      version: 1,
      dispatchedAt: null,
      createdAt: now - 180_000,
      updatedAt: now - 180_000,
    });
  });

  afterAll(async () => {
    conn.client.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("aggregates accurate platform KPIs, 14-day series, user directory & health report", async () => {
    const overview = await service.getOverview();
    expect(overview.kpis.users.total).toBe(3);
    expect(overview.kpis.users.admins).toBe(2);
    expect(overview.kpis.users.activeSessions).toBe(1);
    expect(overview.kpis.workspace.sharedProjects).toBe(1);
    expect(overview.kpis.workspace.tasksCompleted).toBe(1);
    expect(overview.kpis.workspace.notesPinned).toBe(1);
    expect(overview.kpis.habits.activeHabits).toBe(1);
    expect(overview.kpis.habits.logs7d).toBe(1);
    expect(overview.kpis.delivery.undispatchedOutboxBacklog).toBe(1);
    expect(overview.dailySeries).toHaveLength(14);
    expect(overview.health.subsystems.map((s) => s.key)).toEqual([
      "database",
      "redis",
      "inngest",
      "auth",
      "channels",
    ]);
    expect(overview.usersPage.items).toHaveLength(3);

    // Verify SQL GROUP BY daily series captured today's UTC metrics accurately
    const latestPoint = overview.dailySeries[overview.dailySeries.length - 1];
    expect(latestPoint?.newUsers).toBe(3);
    expect(latestPoint?.tasksCreated).toBe(1);
    expect(latestPoint?.tasksCompleted).toBe(1);
    expect(latestPoint?.habitLogs).toBe(1);

    // Report the persistence configuration alongside the live DB probe.
    const dbSub = overview.health.subsystems.find((s) => s.key === "database");
    expect(
      dbSub?.details.some(
        (d) => d.label === "Schema" && d.value.includes("Drizzle migrations")
      )
    ).toBe(true);

    // Verify section-scoped endpoints return accurate independent payloads
    const [summarySection, usersSection, timelineSection] = await Promise.all([
      service.getOverviewSummary(14),
      service.getUsersDirectorySection({ query: "jordan" }),
      service.getTimelineSection("user", 10),
    ]);
    expect(summarySection.kpis.users.total).toBe(3);
    expect(summarySection.dailySeries).toHaveLength(14);
    expect(usersSection.usersPage.total).toBe(1);
    expect(usersSection.usersPage.items[0]?.email).toBe("jordan@folio.test");
    expect(timelineSection.timeline.length).toBeGreaterThanOrEqual(3);

    // Search filter scopes directory accurately
    const filtered = await service.getOverview({ query: "jordan" });
    expect(filtered.usersPage.total).toBe(1);
    expect(filtered.usersPage.items[0]?.email).toBe("jordan@folio.test");
  });

  it.each([
    ["invalid", "", "degraded"],
    ["invalid", "configured-test", "degraded"],
    ["missing", "configured-test", "fallback"],
    ["ready", "", "fallback"],
    ["ready", "configured-test", "healthy"],
  ] as const)("reports %s VAPID and email configuration %s as %s", async (vapid, email, status) => {
    const config = vi.spyOn(webPushTransport, "configuration").mockReturnValue(vapid);
    vi.stubEnv("RESEND_API_KEY", email);
    try {
      const report = await service.runHealthDiagnostics(0, 0);
      expect(report.subsystems.find(item => item.key === "channels")?.status).toBe(status);
      if (vapid === "invalid") expect(report.overallStatus).toBe("degraded");
    } finally {
      config.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("runs audited operational actions (outbox reconcile & expired sweep) and persists immutable audit logs", async () => {
    const outboxRes = await service.reconcileOutboxNow("u-admin");
    expect(outboxRes.reconciledCount).toBe(3);
    expect(mockReconcile).toHaveBeenCalledTimes(1);

    const sweepRes = await service.sweepExpiredRecordsNow("u-admin");
    expect(sweepRes.expiredProjectInvitations).toBe(1);
    expect(sweepRes.expiredHabitRequests).toBe(1);
    expect(sweepRes.prunedSessions).toBe(1);
    expect(sweepRes.prunedVerifications).toBe(1);

    const [invRow] = await conn.db
      .select({ status: projectInvitations.status })
      .from(projectInvitations)
      .where(eq(projectInvitations.id, "inv-expired"));
    expect(invRow?.status).toBe("expired");

    const auditRows = await conn.db.select().from(adminAuditLogs);
    const actions = auditRows.map((a) => a.action);
    expect(actions).toContain("admin.outbox_reconciled");
    expect(actions).toContain("admin.expired_swept");
  });

  it("quarantines once, recovers with the restored key and only purges aged quarantine with an audit", async () => {
    const day = 86_400_000;
    let now = Date.now();
    const bus = new InMemoryEventBus();
    const operator = new AdminService(repo, conn.db, { reconcileUndispatchedBatch: async () => 0 }, bus, () => now);
    const event = await enqueueNotification(conn.db, "u-admin", now - day, {
      id: "recover-after-key-change",
      name: "app/operation.step_flagged",
      data: { flagId: "flag", operationId: "op", operationTitle: "Fixture", ownerId: "u-member",
        reporterName: "Admin", stepKey: "step", messagePreview: "fixture" },
    });
    await conn.db.insert(notificationOutbox).values({
      id: "damaged", actorId: "u-admin", createdAt: now - day, envelope: "unreadable",
    });
    vi.stubEnv("NOTIFICATION_OUTBOX_SECRET", "temporary-incorrect-test-key");
    try {
      await operator.reconcileOutboxNow("u-admin");
      const rows = await conn.db.select().from(notificationOutbox);
      expect(rows.map(row => row.quarantinedAt)).toEqual([now, now]);
      expect((await repo.getPlatformKpis(now)).delivery).toMatchObject({
        undispatchedOutboxBacklog: 1, quarantinedNotifications: 2,
      });
      ++now;
      await operator.reconcileOutboxNow("u-admin");
      expect(await operator.retryQuarantinedNotifications("u-admin")).toMatchObject({ delivered: 0, unreadable: 2 });
      expect((await conn.db.select().from(notificationOutbox)).map(row => row.quarantinedAt)).toEqual([now - 1, now - 1]);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(await operator.retryQuarantinedNotifications("u-admin")).toMatchObject({ delivered: 1, unreadable: 1 });
    expect(bus.events).toEqual([event]);
    expect(await operator.purgeQuarantinedNotifications("u-admin")).toEqual({ purged: 0 });
    now += 14 * day;
    await conn.db.insert(notificationOutbox).values({
      id: "fresh", actorId: "u-admin", createdAt: now - 30 * day, quarantinedAt: now, envelope: "recent quarantine",
    });
    expect(await operator.purgeQuarantinedNotifications("u-admin")).toEqual({ purged: 1 });
    expect((await conn.db.select().from(notificationOutbox)).map(row => row.id)).toEqual(["fresh"]);
    const log = await conn.db.select().from(adminAuditLogs).where(eq(adminAuditLogs.action, "admin.notification_quarantine_purged"));
    expect(log.map(row => JSON.parse(row.metadataJson))).toContainEqual({ purged: 1 });
    const timeline = await repo.listPlatformTimeline("audit", 20);
    expect(timeline).toEqual(expect.arrayContaining([
      expect.objectContaining({
        action: "admin.notification_quarantine_retried", title: "Platform Admin retried quarantined notifications",
        detail: "1 recovered · 1 still unreadable", tone: "reminder",
      }),
      expect.objectContaining({
        action: "admin.notification_quarantine_purged", title: "Platform Admin purged quarantined notifications",
        detail: "1 event permanently deleted", tone: "done",
      }),
    ]));
  });

  it("enforces self/admin suspension guardrails, revokes sessions on suspend, and restores cleanly", async () => {
    // Self-suspension blocked
    await expect(
      service.setUserSuspension("u-admin", "u-admin", true)
    ).rejects.toBeInstanceOf(ForbiddenError);

    // Suspending another active admin blocked
    await expect(
      service.setUserSuspension("u-admin", "u-admin-2", true)
    ).rejects.toBeInstanceOf(ForbiddenError);

    // Self session revocation blocked
    await expect(
      service.revokeUserSessions("u-admin", "u-admin")
    ).rejects.toBeInstanceOf(ValidationError);

    // Suspending a regular member atomically sets isSuspended=true and revokes active sessions
    const suspended = await service.setUserSuspension(
      "u-admin",
      "u-member",
      true
    );
    expect(suspended.isSuspended).toBe(true);
    expect(suspended.revokedSessions).toBe(1);

    const remainingSessions = await conn.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, "u-member"));
    expect(remainingSessions).toHaveLength(0);

    // Restoring the member clears isSuspended and logs audit row
    const restored = await service.setUserSuspension(
      "u-admin",
      "u-member",
      false
    );
    expect(restored.isSuspended).toBe(false);

    const timeline = await repo.listPlatformTimeline("audit", 20);
    expect(timeline.some((e) => e.action === "admin.user_suspended")).toBe(true);
    expect(timeline.some((e) => e.action === "admin.user_unsuspended")).toBe(
      true
    );
  });

  it("downgrades Inngest health to fallback when production cron heartbeats show stale manifest drift and audits sync actions", async () => {
    const staleNow = Date.parse("2026-12-12T19:29:00.000Z");
    const staleTracker: CronHeartbeatTrackerPort = {
      record: async () => undefined,
      listAll: async () =>
        TRACKED_CRON_JOBS.map((job) => ({
          jobId: job.jobId,
          schedule: job.schedule,
          lastRunAt:
            job.jobId === "reconcile-undispatched-reminders"
              ? Date.parse("2026-12-12T19:20:00.000Z")
              : job.jobId === "habit-nudge-dispatcher"
                ? Date.parse("2026-12-12T19:15:00.000Z")
                : null,
          status:
            job.jobId === "reconcile-undispatched-reminders" ||
            job.jobId === "habit-nudge-dispatcher"
              ? "ok"
              : "never",
          summary: null,
        })),
      getLastSyncAttempt: async () => null,
    };

    vi.stubEnv("INNGEST_DEV", "");
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("INNGEST_EVENT_KEY", "test-event-key");
    vi.stubEnv("INNGEST_SIGNING_KEY", "test-signing-key");
    try {
      const prodAdmin = new AdminService(
        repo,
        conn.db,
        { reconcileUndispatchedBatch: async () => 0 },
        new InMemoryEventBus(),
        () => staleNow,
        staleTracker
      );
      const report = await prodAdmin.runHealthDiagnostics(0, 4);
      const inngestSub = report.subsystems.find((s) => s.key === "inngest");
      expect(inngestSub?.status).toBe("fallback");
      expect(inngestSub?.summary).toContain("Sync outdated");
      expect(
        inngestSub?.details.some(
          (d) => d.label === "Cron Sync" && d.value.includes("re-sync required")
        )
      ).toBe(true);

      await prodAdmin.recordInngestSyncAudit("u-admin", {
        syncedAt: staleNow,
        ok: true,
        status: 200,
        modified: true,
        functionCount: 18,
        serveUrl: "https://folio.renult.xyz/api/inngest",
        message: "Manifest updated",
      });

      const auditTimeline = await repo.listPlatformTimeline("audit", 10);
      expect(
        auditTimeline.some(
          (ev) =>
            ev.action === "admin.inngest_synced" &&
            ev.detail?.includes("18 functions synced")
        )
      ).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
