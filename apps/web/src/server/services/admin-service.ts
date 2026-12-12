import { purgeAgedNotificationQuarantine, reconcileNotifications, type OutboxCursor } from "@repo/core/services/notification-outbox";
import { defaultEventBus, type EventBus } from "@repo/core/providers/event-bus";
import { webPushTransport } from "@repo/core/providers/channels/web-push-notification-channel";
import { sql } from "drizzle-orm";
import { getConfiguredAdminEmails } from "@repo/core/policies/admin-policy";
import { isEmailPasswordAuthEnabled, isGoogleOAuthConfigured } from "@/server/auth";
import {
  DrizzleAdminRepository,
  type AdminRepository,
  type AdminUserDirectoryFilter,
  type AdminUsersDirectoryPage,
  type DailyPlatformMetricPoint,
  type PlatformKpis,
  type PlatformTimelineCategory,
  type PlatformTimelineEvent,
  type SweepExpiredSummary,
} from "@repo/core/dal/admin-repository";
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "@repo/core/dal/errors";
import { db, withDbRetry, type AppDatabase } from "@repo/db";
import {
  DEFAULT_INNGEST_CONCURRENCY,
  INNGEST_CRON_CONCURRENCY,
} from "@repo/core/inngest-client";
import { inngestFunctions } from "@/server/inngest/registry";
import {
  analyzeInngestSyncHealth,
  defaultCronHeartbeatTracker,
  type CronHeartbeatTrackerPort,
} from "@repo/core/providers/cron-heartbeat";
import { getRedisBackend } from "@repo/core/providers/redis/client";
import type {
  AdminInngestSyncResultDto,
  InngestSyncHealthDto,
} from "@repo/contracts";
import {
  syncAdminRolesFromEnv,
  type AdminRoleSyncResult,
} from "@repo/core/services/admin-role-sync";
import {
  DEFAULT_OUTBOX_MIN_AGE_MS,
  DEFAULT_SWEEPER_BATCH_SIZE,
  ReminderService,
} from "@repo/core/services/reminder-service";

export type HealthProbeStatus = "healthy" | "fallback" | "degraded";

export interface HealthSubsystemCheck {
  key: "database" | "redis" | "inngest" | "auth" | "channels";
  label: string;
  status: HealthProbeStatus;
  summary: string;
  latencyMs: number | null;
  details: Array<{ label: string; value: string }>;
}

export interface PlatformHealthReport {
  overallStatus: HealthProbeStatus;
  checkedAtMs: number;
  subsystems: HealthSubsystemCheck[];
}

export interface AdminOverviewSummaryPayload {
  generatedAtMs: number;
  kpis: PlatformKpis;
  dailySeries: DailyPlatformMetricPoint[];
  health: PlatformHealthReport;
  configuredAdminCount: number;
}

export interface AdminUsersSectionPayload {
  generatedAtMs: number;
  usersPage: AdminUsersDirectoryPage;
}

export interface AdminTimelineSectionPayload {
  generatedAtMs: number;
  timeline: PlatformTimelineEvent[];
}

export interface AdminOverviewPayload extends AdminOverviewSummaryPayload {
  usersPage: AdminUsersDirectoryPage;
  timeline: PlatformTimelineEvent[];
}

export interface AdminOverviewQueryOptions extends AdminUserDirectoryFilter {
  timelineCategory?: PlatformTimelineCategory;
  days?: number;
}

const PROBE_TIMEOUT_MS = 1_500;

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Probe timed out")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

interface LiveSubsystemProbes {
  dbStatus: HealthProbeStatus;
  dbLatencyMs: number | null;
  redisStatus: HealthProbeStatus;
  redisLatencyMs: number | null;
  redisLabel: string;
  redisTier: string;
  inngestSyncHealth: InngestSyncHealthDto;
}

export class AdminService {
  private readonly repo: AdminRepository;
  private readonly reminders: Pick<ReminderService, "reconcileUndispatchedBatch">;

  constructor(
    repo?: AdminRepository,
    private readonly database: AppDatabase = db,
    reminders?: Pick<ReminderService, "reconcileUndispatchedBatch">,
    private readonly bus: EventBus = defaultEventBus,
    private readonly now: () => number = Date.now,
    private readonly cronHeartbeats: CronHeartbeatTrackerPort = defaultCronHeartbeatTracker
  ) {
    this.repo = repo ?? new DrizzleAdminRepository(database);
    this.reminders = reminders ?? new ReminderService({ database, eventBus: bus, now });
  }

  private async probeLiveSubsystems(): Promise<LiveSubsystemProbes> {
    const redisBackend = getRedisBackend();
    const nowMs = this.now();

    const [dbProbe, redisProbe, cronHeartbeats, lastSync] = await Promise.all([
      (async (): Promise<{
        status: HealthProbeStatus;
        latencyMs: number | null;
      }> => {
        try {
          const t0 = performance.now();
          await withTimeout(this.database.get(sql`SELECT 1`), PROBE_TIMEOUT_MS);
          return {
            status: "healthy",
            latencyMs: Math.max(0, Math.round(performance.now() - t0)),
          };
        } catch {
          return { status: "degraded", latencyMs: null };
        }
      })(),
      (async (): Promise<{
        status: HealthProbeStatus;
        latencyMs: number | null;
        label: string;
      }> => {
        if (redisBackend.kind === "upstash") {
          try {
            const t0 = performance.now();
            await withTimeout(redisBackend.client.ping(), PROBE_TIMEOUT_MS);
            return {
              status: "healthy",
              latencyMs: Math.max(0, Math.round(performance.now() - t0)),
              label: "Upstash Redis REST",
            };
          } catch {
            return {
              status: "degraded",
              latencyMs: null,
              label: "Upstash Redis REST (unreachable / timed out)",
            };
          }
        }
        if (redisBackend.kind === "local_redis") {
          try {
            const t0 = performance.now();
            await withTimeout(redisBackend.client.ping(), PROBE_TIMEOUT_MS);
            return {
              status: "healthy",
              latencyMs: Math.max(0, Math.round(performance.now() - t0)),
              label: "Local Redis (ioredis)",
            };
          } catch {
            return {
              status: "fallback",
              latencyMs: null,
              label: "Local Redis unreachable (Memory fallback active)",
            };
          }
        }
        return {
          status: "fallback",
          latencyMs: null,
          label: "In-Memory Fallback",
        };
      })(),
      this.cronHeartbeats.listAll().catch(() => []),
      this.cronHeartbeats.getLastSyncAttempt
        ? this.cronHeartbeats.getLastSyncAttempt().catch(() => null)
        : Promise.resolve(null),
    ]);

    return {
      dbStatus: dbProbe.status,
      dbLatencyMs: dbProbe.latencyMs,
      redisStatus: redisProbe.status,
      redisLatencyMs: redisProbe.latencyMs,
      redisLabel: redisProbe.label,
      redisTier: redisBackend.kind,
      inngestSyncHealth: analyzeInngestSyncHealth(cronHeartbeats, lastSync, nowMs),
    };
  }

  private buildHealthReport(
    outboxBacklogCount: number,
    pushSubscriptionsCount: number,
    probes: LiveSubsystemProbes
  ): PlatformHealthReport {
    const checkedAtMs = this.now();

    const dbUrl = process.env.TURSO_DATABASE_URL?.trim() || "file:local.db";
    const dbMode =
      (!dbUrl.startsWith("file:") && dbUrl !== ":memory:") ||
      Boolean(process.env.TURSO_SYNC_URL?.trim())
        ? "Turso Remote"
        : "Local SQLite (WAL)";

    const isVercelProd = process.env.VERCEL_ENV?.trim() === "production";
    const inngestDev = !isVercelProd && process.env.INNGEST_DEV === "1";
    const inngestCloudConfigured = Boolean(
      process.env.INNGEST_EVENT_KEY?.trim() &&
        process.env.INNGEST_SIGNING_KEY?.trim()
    );
    const inngestMode = inngestDev
      ? "Local Dev Server"
      : inngestCloudConfigured
        ? "Inngest Cloud"
        : "Unconfigured (Outbox queued)";
    const syncState = probes.inngestSyncHealth.state;
    const isCloudSyncStale =
      inngestCloudConfigured &&
      !inngestDev &&
      (syncState === "stale" || (isVercelProd && syncState === "never_synced"));
    const isCloudCronError =
      inngestCloudConfigured && !inngestDev && syncState === "error";
    const syncStatusLabel =
      syncState === "synced"
        ? "Synced"
        : syncState === "pending_verification"
          ? "Synced · awaiting next tick"
          : syncState === "stale"
            ? "Outdated — re-sync required"
            : syncState === "error"
              ? "Cron execution error"
              : "Never verified";
    const inngestStatus: HealthProbeStatus =
      outboxBacklogCount > 25 || isCloudCronError
        ? "degraded"
        : isCloudSyncStale
          ? "fallback"
          : inngestDev || inngestCloudConfigured
            ? "healthy"
            : "fallback";

    const googleConfigured = isGoogleOAuthConfigured();
    const emailPasswordEnabled = isEmailPasswordAuthEnabled();
    const configuredAdmins = getConfiguredAdminEmails();
    const authMode = emailPasswordEnabled
      ? "Dual (Google + Email/Password)"
      : "Google OAuth Only (Prod)";
    const authStatus: HealthProbeStatus =
      !emailPasswordEnabled && !googleConfigured ? "degraded" : "healthy";

    const vapidStatus = webPushTransport.configuration();
    const vapidReady = vapidStatus === "ready";
    const resendReady = Boolean(process.env.RESEND_API_KEY?.trim());
    const channelsStatus: HealthProbeStatus = vapidStatus === "invalid"
      ? "degraded"
      : vapidReady && resendReady ? "healthy" : "fallback";

    const subsystems: HealthSubsystemCheck[] = [
      {
        key: "database",
        label: "Turso / libSQL",
        status: probes.dbStatus,
        summary:
          probes.dbStatus === "healthy"
            ? `${dbMode} connected`
            : "Database unreachable",
        latencyMs: probes.dbLatencyMs,
        details: [
          { label: "Mode", value: dbMode },
          { label: "Schema", value: "Drizzle migrations · foreign keys" },
        ],
      },
      {
        key: "redis",
        label: "Rate Limiting",
        status: probes.redisStatus,
        summary: probes.redisLabel,
        latencyMs: probes.redisLatencyMs,
        details: [
          { label: "Tier", value: probes.redisTier },
          { label: "Security", value: "RBAC bypasses Redis (Turso direct)" },
        ],
      },
      {
        key: "inngest",
        label: "Inngest v4 Engine",
        status: inngestStatus,
        summary: isCloudSyncStale
          ? `${inngestFunctions.length} functions · ${inngestMode} · Sync outdated`
          : isCloudCronError
            ? `${inngestFunctions.length} functions · ${inngestMode} · Cron error`
            : `${inngestFunctions.length} functions · ${inngestMode}`,
        latencyMs: null,
        details: [
          {
            label: "Cron Sync",
            value: syncStatusLabel,
          },
          {
            label: "Concurrency",
            value: `Workers ${DEFAULT_INNGEST_CONCURRENCY} · Crons ${INNGEST_CRON_CONCURRENCY}`,
          },
          {
            label: "Outbox Backlog (>60s)",
            value: `${outboxBacklogCount}`,
          },
        ],
      },
      {
        key: "auth",
        label: "Auth & Admin Policy",
        status: authStatus,
        summary: authMode,
        latencyMs: null,
        details: [
          {
            label: "Google OAuth",
            value: googleConfigured ? "Configured" : "Not set",
          },
          {
            label: "ADMIN_EMAILS",
            value: `${configuredAdmins.length} allowlisted`,
          },
        ],
      },
      {
        key: "channels",
        label: "Delivery Channels",
        status: channelsStatus,
        summary: `${vapidReady ? "VAPID Push Ready" : vapidStatus === "invalid" ? "Invalid VAPID configuration" : "Push Inactive"} · ${resendReady ? "Resend Active" : "Notification email disabled"}`,
        latencyMs: null,
        details: [
          { label: "Push Devices", value: `${pushSubscriptionsCount}` },
          {
            label: "Email Transport",
            value: resendReady ? "Resend API" : "Auth/invite console only",
          },
        ],
      },
    ];

    const hasDegraded = subsystems.some((s) => s.status === "degraded");
    const hasFallback = subsystems.some((s) => s.status === "fallback");
    const overallStatus: HealthProbeStatus = hasDegraded
      ? "degraded"
      : hasFallback
        ? "fallback"
        : "healthy";

    return {
      overallStatus,
      checkedAtMs,
      subsystems,
    };
  }

  async runHealthDiagnostics(
    outboxBacklogCount: number,
    pushSubscriptionsCount: number
  ): Promise<PlatformHealthReport> {
    const probes = await this.probeLiveSubsystems();
    return this.buildHealthReport(
      outboxBacklogCount,
      pushSubscriptionsCount,
      probes
    );
  }

  async getOverviewSummary(days = 14): Promise<AdminOverviewSummaryPayload> {
    const nowMs = this.now();
    const [kpis, dailySeries, probes] = await Promise.all([
      this.repo.getPlatformKpis(nowMs),
      this.repo.getDailyPlatformSeries(days, nowMs),
      this.probeLiveSubsystems(),
    ]);

    const health = this.buildHealthReport(
      kpis.delivery.undispatchedOutboxBacklog,
      kpis.delivery.pushSubscriptions,
      probes
    );

    return {
      generatedAtMs: nowMs,
      kpis,
      dailySeries,
      health,
      configuredAdminCount: getConfiguredAdminEmails().length,
    };
  }

  async getUsersDirectorySection(
    options: AdminUserDirectoryFilter = {}
  ): Promise<AdminUsersSectionPayload> {
    const nowMs = this.now();
    const usersPage = await this.repo.listUsersDirectory(options, nowMs);
    return {
      generatedAtMs: nowMs,
      usersPage,
    };
  }

  async getTimelineSection(
    category: PlatformTimelineCategory = "all",
    limit = 60
  ): Promise<AdminTimelineSectionPayload> {
    const nowMs = this.now();
    const timeline = await this.repo.listPlatformTimeline(category, limit);
    return {
      generatedAtMs: nowMs,
      timeline,
    };
  }

  async getOverview(
    options: AdminOverviewQueryOptions = {}
  ): Promise<AdminOverviewPayload> {
    const nowMs = this.now();
    const [kpis, dailySeries, usersPage, timeline, probes] = await Promise.all([
      this.repo.getPlatformKpis(nowMs),
      this.repo.getDailyPlatformSeries(options.days ?? 14, nowMs),
      this.repo.listUsersDirectory(options, nowMs),
      this.repo.listPlatformTimeline(options.timelineCategory ?? "all", 60),
      this.probeLiveSubsystems(),
    ]);

    const health = this.buildHealthReport(
      kpis.delivery.undispatchedOutboxBacklog,
      kpis.delivery.pushSubscriptions,
      probes
    );

    return {
      generatedAtMs: nowMs,
      kpis,
      dailySeries,
      health,
      usersPage,
      timeline,
      configuredAdminCount: getConfiguredAdminEmails().length,
    };
  }

  async reconcileOutboxNow(actorUserId: string): Promise<{
    reconciledCount: number;
  }> {
    const reminderCount = await this.reminders.reconcileUndispatchedBatch(
      DEFAULT_SWEEPER_BATCH_SIZE,
      DEFAULT_OUTBOX_MIN_AGE_MS
    );
    const nowMs = this.now();
    const social = await reconcileNotifications(
      this.database, this.bus, { nowMs, cutoff: nowMs - DEFAULT_OUTBOX_MIN_AGE_MS }
    );
    const reconciledCount = reminderCount + social.delivered;

    await withDbRetry(() =>
      this.repo.recordAuditLog({
        actorUserId,
        action: "admin.outbox_reconciled",
        targetType: "system",
        metadata: { reconciledCount, unreadable: social.unreadable },
      })
    );

    return { reconciledCount };
  }

  async retryQuarantinedNotifications(actorUserId: string, after?: OutboxCursor) {
    const result = await reconcileNotifications(this.database, this.bus, {
      after, retryQuarantine: true, nowMs: this.now(),
    });
    await withDbRetry(() => this.repo.recordAuditLog({
      actorUserId,
      action: "admin.notification_quarantine_retried",
      targetType: "system",
      metadata: { delivered: result.delivered, unreadable: result.unreadable },
    }));
    return result;
  }

  async purgeQuarantinedNotifications(actorUserId: string) {
    const nowMs = this.now();
    return withDbRetry(() => this.database.transaction(async (tx) => {
      const purged = await purgeAgedNotificationQuarantine(tx, nowMs);
      await this.repo.recordAuditLog({
        actorUserId,
        action: "admin.notification_quarantine_purged",
        targetType: "system",
        metadata: { purged },
      }, tx);
      return { purged };
    }));
  }

  async sweepExpiredRecordsNow(
    actorUserId: string
  ): Promise<SweepExpiredSummary> {
    const nowMs = this.now();
    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const summary = await this.repo.sweepExpiredRecords(nowMs, tx);
        await this.repo.recordAuditLog(
          {
            actorUserId,
            action: "admin.expired_swept",
            targetType: "system",
            metadata: { ...summary },
          },
          tx
        );
        return summary;
      })
    );
  }

  async syncAdminRolesNow(
    actorUserId: string,
    rawEnv: string | undefined = process.env.ADMIN_EMAILS
  ): Promise<AdminRoleSyncResult> {
    const result = await syncAdminRolesFromEnv(
      this.database,
      rawEnv,
      actorUserId
    );
    // If sync made zero changes, still record the explicit operator audit action
    if (result.promotedEmails.length === 0 && result.demotedEmails.length === 0) {
      await withDbRetry(() =>
        this.repo.recordAuditLog({
          actorUserId,
          action: "admin.roles_synced",
          targetType: "system",
          metadata: {
            configuredCount: result.configuredEmails.length,
            promotedCount: 0,
            demotedCount: 0,
            activeAdminCount: result.activeAdminCount,
          },
        })
      );
    }
    return result;
  }

  async recordInngestSyncAudit(
    actorUserId: string,
    result: AdminInngestSyncResultDto
  ): Promise<void> {
    await withDbRetry(() =>
      this.repo.recordAuditLog({
        actorUserId,
        action: "admin.inngest_synced",
        targetType: "system",
        metadata: {
          ok: result.ok,
          status: result.status,
          modified: result.modified,
          functionCount: result.functionCount,
          serveUrl: result.serveUrl,
          message: result.message,
        },
      })
    );
  }

  async revokeUserSessions(
    actorUserId: string,
    targetUserId: string
  ): Promise<{ revokedSessions: number; targetEmail: string }> {
    if (!targetUserId.trim()) {
      throw new ValidationError("Target user ID is required.");
    }
    if (actorUserId === targetUserId) {
      throw new ValidationError(
        "Use normal Sign out in the sidebar to end your own session."
      );
    }

    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const target = await this.repo.getUserForAdminAction(targetUserId, tx);
        if (!target) {
          throw new NotFoundError("Target user not found.");
        }

        const revokedSessions = await this.repo.revokeUserSessions(
          targetUserId,
          tx
        );

        await this.repo.recordAuditLog(
          {
            actorUserId,
            action: "admin.user_sessions_revoked",
            targetType: "user",
            targetId: target.id,
            metadata: {
              targetEmail: target.email,
              revokedSessions,
            },
          },
          tx
        );

        return { revokedSessions, targetEmail: target.email };
      })
    );
  }

  async setUserSuspension(
    actorUserId: string,
    targetUserId: string,
    suspended: boolean
  ): Promise<{
    userId: string;
    email: string;
    isSuspended: boolean;
    revokedSessions: number;
  }> {
    if (!targetUserId.trim()) {
      throw new ValidationError("Target user ID is required.");
    }
    if (actorUserId === targetUserId) {
      throw new ForbiddenError("You cannot suspend your own administrator account.");
    }

    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const target = await this.repo.getUserForAdminAction(targetUserId, tx);
        if (!target) {
          throw new NotFoundError("Target user not found.");
        }

        if (suspended && target.role === "admin") {
          throw new ForbiddenError(
            "Active administrators cannot be suspended. Remove their email from ADMIN_EMAILS first."
          );
        }

        await this.repo.setUserSuspended(target.id, suspended, tx);
        const revokedSessions = suspended
          ? await this.repo.revokeUserSessions(target.id, tx)
          : 0;

        await this.repo.recordAuditLog(
          {
            actorUserId,
            action: suspended
              ? "admin.user_suspended"
              : "admin.user_unsuspended",
            targetType: "user",
            targetId: target.id,
            metadata: {
              targetEmail: target.email,
              revokedSessions,
            },
          },
          tx
        );

        return {
          userId: target.id,
          email: target.email,
          isSuspended: suspended,
          revokedSessions,
        };
      })
    );
  }
}

export const adminService = new AdminService();
