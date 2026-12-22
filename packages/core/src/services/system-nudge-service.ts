import type {
  AdminNudgeAnalyticsDto,
  AdminNudgeDryRunDto,
  AdminPipelineDiagnosticsDto,
  NudgePreviewDto,
  NudgeSuppressionReason,
  NudgeTone,
  SystemNudgeCategory,
  UpdateNudgePreferencesInput,
  UserNudgePreferencesDto,
  UserNudgeStatusDto,
} from "@repo/contracts";
import { NotFoundError, RateLimitError } from "@repo/core/dal/errors";
import {
  nudgeRepository,
  type MarkNudgeOpenedResult,
  type NudgeRepository,
} from "@repo/core/dal/nudge-repository";
import { getLocalDateKey } from "@repo/core/domain/habit-analytics";
import {
  computeNextBackoffState,
  evaluateNudgeEligibility,
  getLocalHour,
  NUDGE_ACTIVE_SUPPRESSION_MS,
  NUDGE_QUIET_END_HOUR,
  NUDGE_QUIET_START_HOUR,
  resolveSmartDefaultHour,
  resolveTargetLocalHour,
  selectAndRenderBestNudge,
} from "@repo/core/domain/nudge-engine";
import {
  getInngestRuntimeDiagnostics,
  resolveInngestServeUrl,
} from "@repo/core/inngest-client";
import {
  defaultActivityTracker,
  type ActivityTrackerPort,
} from "@repo/core/providers/activity-tracker";
import {
  analyzeInngestSyncHealth,
  defaultCronHeartbeatTracker,
  type CronHeartbeatTrackerPort,
} from "@repo/core/providers/cron-heartbeat";
import {
  WebPushNotificationChannel,
  webPushTransport,
} from "@repo/core/providers/channels/web-push-notification-channel";
import type {
  NotificationChannel,
  NotificationDispatchResult,
} from "@repo/core/providers/notification-channel";
import {
  getRedisBackend,
  type RedisBackend,
} from "@repo/core/providers/redis/client";
import {
  defaultRateLimiter,
  type RateLimiter,
} from "@repo/core/providers/redis/rate-limiter";

const BATCH_USER_CONCURRENCY = 10;
const DRY_RUN_PAGE_SIZE = 200;
const DRY_RUN_MAX_PAGES = 25;

export interface DispatchUserNudgeResult {
  userId: string;
  status:
    | "delivered"
    | "failed_expired"
    | "skipped"
    | "already_claimed"
    | "transient_error";
  reason?: NudgeSuppressionReason;
  category?: SystemNudgeCategory;
  logId?: string;
}

export interface DispatchBatchPageResult {
  candidatesChecked: number;
  delivered: number;
  failedExpired: number;
  skipped: number;
  skippedByReason: Partial<Record<NudgeSuppressionReason, number>>;
  alreadyClaimed: number;
  transientErrors: number;
  lastUserId: string | null;
}

export interface SystemNudgeServiceDeps {
  repo?: NudgeRepository;
  /** Strictly push-only delivery channel (never email, never in-app bell). */
  webPushChannel?: NotificationChannel;
  activityTracker?: ActivityTrackerPort;
  cronHeartbeats?: CronHeartbeatTrackerPort;
  redisBackendResolver?: () => RedisBackend;
  rateLimiter?: RateLimiter;
  now?: () => number;
}

const REDIS_PROBE_TIMEOUT_MS = 1_500;

async function withProbeTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Redis probe timed out")), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function appendNudgeIdToDeepLink(deepLink: string, nudgeId: string): string {
  const separator = deepLink.includes("?") ? "&" : "?";
  return `${deepLink}${separator}nudgeId=${encodeURIComponent(nudgeId)}`;
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker(): Promise<void> {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await worker(items[current]!);
    }
  }

  const workerCount = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

/**
 * Push-only daily engagement orchestrator.
 *
 * Invariants:
 * 1. Injects ONLY `WebPushNotificationChannel` (zero email, zero in-app notifications).
 * 2. Zero external network I/O inside SQLite/Turso transactions.
 * 3. Atomic `(user_id, local_date_key)` claim guarantees at-most-once delivery per day.
 */
export class SystemNudgeService {
  private readonly repo: NudgeRepository;
  private readonly webPushChannel: NotificationChannel;
  private readonly activityTracker: ActivityTrackerPort;
  private readonly cronHeartbeats: CronHeartbeatTrackerPort;
  private readonly redisBackendResolver: () => RedisBackend;
  private readonly rateLimiter: RateLimiter;
  private readonly now: () => number;

  constructor(deps: SystemNudgeServiceDeps = {}) {
    this.repo = deps.repo ?? nudgeRepository;
    this.webPushChannel =
      deps.webPushChannel ?? new WebPushNotificationChannel();
    this.activityTracker = deps.activityTracker ?? defaultActivityTracker;
    this.cronHeartbeats = deps.cronHeartbeats ?? defaultCronHeartbeatTracker;
    this.redisBackendResolver = deps.redisBackendResolver ?? getRedisBackend;
    this.rateLimiter = deps.rateLimiter ?? defaultRateLimiter;
    this.now = deps.now ?? (() => Date.now());
  }

  async ensurePreferences(userId: string): Promise<UserNudgePreferencesDto> {
    return this.repo.ensureUserPreferences(userId);
  }

  async updatePreferences(
    userId: string,
    patch: UpdateNudgePreferencesInput
  ): Promise<UserNudgePreferencesDto> {
    return this.repo.updateUserPreferences(userId, patch, this.now());
  }

  async resumeAutoPaused(userId: string): Promise<UserNudgePreferencesDto> {
    return this.repo.resumeAutoPausedNudges(userId, this.now());
  }

  async recordUserReturn(userId: string): Promise<boolean> {
    const nowMs = this.now();
    await this.activityTracker.touchActive(userId, nowMs);
    return this.repo.recordUserReturn(userId, nowMs);
  }

  async recordNudgeOpened(
    userId: string,
    nudgeId: string
  ): Promise<MarkNudgeOpenedResult> {
    const nowMs = this.now();
    const result = await this.repo.markNudgeOpened(userId, nudgeId, nowMs);
    if (result.owned) {
      await this.activityTracker.touchActive(userId, nowMs);
    }
    return result;
  }

  async dispatchForUser(
    userId: string,
    options?: { nowMs?: number; lastActiveAt?: number | null }
  ): Promise<DispatchUserNudgeResult> {
    const nowMs = options?.nowMs ?? this.now();
    const context = await this.repo.loadUserNudgeContext(userId, nowMs);
    if (!context) {
      return { userId, status: "skipped", reason: "no_candidate" };
    }

    const lastActiveAt =
      options?.lastActiveAt !== undefined
        ? options.lastActiveAt
        : await this.activityTracker.getLastActiveAt(userId);

    const eligibility = evaluateNudgeEligibility({
      nowMs,
      timezone: context.timezone,
      hasActivePushSubscription: context.hasActivePushSubscription,
      prefs: context.prefs,
      hasActiveHabits: context.snapshot.habits.totalActiveCount > 0,
      scheduledHabitsTodayCount: context.snapshot.habits.scheduledTodayCount,
      explicitEveningCheckinTime: context.snapshot.explicitEveningCheckinTime,
      hasNudgeForToday: context.hasNudgeForToday,
      lastActiveAt,
    });

    if (!eligibility.eligible) {
      return { userId, status: "skipped", reason: eligibility.reason };
    }

    const selected = selectAndRenderBestNudge({
      snapshot: context.snapshot,
      history: context.history,
      localDateKey: eligibility.localDateKey,
      tone: context.prefs.tone,
      privacyMode: context.prefs.privacyMode,
    });

    if (!selected) {
      return { userId, status: "skipped", reason: "no_candidate" };
    }

    // Phase 1 (ACID): Atomic daily slot claim — zero network I/O inside DB write
    const claimedLog = await this.repo.claimDailyNudgeSlot({
      userId,
      localDateKey: eligibility.localDateKey,
      category: selected.rendered.category,
      templateKey: selected.rendered.templateKey,
      deepLink: selected.rendered.deepLink,
      sentAt: nowMs,
    });

    if (!claimedLog) {
      return {
        userId,
        status: "already_claimed",
        reason: "already_sent_today",
      };
    }

    // Phase 2 (External I/O outside transaction): Push-only delivery
    const targetUrl = appendNudgeIdToDeepLink(
      selected.rendered.deepLink,
      claimedLog.id
    );

    let pushResult: NotificationDispatchResult;
    try {
      pushResult = await this.webPushChannel.send({
        userId,
        type: "system_nudge",
        title: selected.rendered.title,
        body: selected.rendered.body,
        entityType: "system_nudge",
        entityId: claimedLog.id,
        deliveryKey: `system-nudge-${userId}-${eligibility.localDateKey}`,
        deepLink: targetUrl,
        url: targetUrl,
        tag: "daily-nudge",
        data: {
          nudgeId: claimedLog.id,
          type: "system_nudge",
          category: selected.rendered.category,
        },
        timezone: context.timezone,
      });
    } catch {
      // WebPushNotificationChannel only throws when 0 endpoints succeeded on a
      // transient 5xx/429/network error. Release the uncommitted `claimed` slot so
      // a later hourly tick can still deliver today's nudge cleanly.
      await this.repo
        .releaseTransientClaim(userId, claimedLog.id)
        .catch(() => undefined);
      return {
        userId,
        status: "transient_error",
        category: selected.rendered.category,
        logId: claimedLog.id,
      };
    }

    // Phase 3 (Short ACID transaction): Finalize delivery & fatigue backoff
    if (pushResult.delivered) {
      const nextBackoff = computeNextBackoffState(
        context.prefs.ignoredStreak,
        nowMs
      );
      await this.repo.finalizeDeliveredNudge(
        userId,
        claimedLog.id,
        nextBackoff,
        nowMs
      );
      return {
        userId,
        status: "delivered",
        category: selected.rendered.category,
        logId: claimedLog.id,
      };
    }

    if (pushResult.skipped) {
      // Nothing was attempted (push not configured, or no device left), so the day is not used up.
      await this.repo.releaseTransientClaim(userId, claimedLog.id).catch(() => undefined);
      return {
        userId,
        status: "transient_error",
        category: selected.rendered.category,
        logId: claimedLog.id,
      };
    }

    await this.repo.markNudgeFailedExpired(userId, claimedLog.id);
    return {
      userId,
      status: "failed_expired",
      category: selected.rendered.category,
      logId: claimedLog.id,
    };
  }

  async dispatchBatchPage(
    params: {
      limit?: number;
      afterUserId?: string | null;
      nowMs?: number;
    } = {}
  ): Promise<DispatchBatchPageResult> {
    const limit = params.limit ?? 200;
    const nowMs = params.nowMs ?? this.now();
    const candidates = await this.repo.listPushEligibleCandidatesPage(
      limit,
      params.afterUserId ?? null
    );

    if (candidates.length === 0) {
      return {
        candidatesChecked: 0,
        delivered: 0,
        failedExpired: 0,
        skipped: 0,
        skippedByReason: {},
        alreadyClaimed: 0,
        transientErrors: 0,
        lastUserId: null,
      };
    }

    const candidateIds = candidates.map((c) => c.userId);
    const [activeMap, recentClaimedDatesMap] = await Promise.all([
      this.activityTracker.getLastActiveBatch(candidateIds),
      this.repo.listRecentClaimedDateKeysByUsers(
        candidateIds,
        nowMs - 36 * 60 * 60 * 1000
      ),
    ]);

    const outcomes = await runWithConcurrency(
      candidates,
      BATCH_USER_CONCURRENCY,
      async (candidate) => {
        try {
          const lastActiveAt = activeMap.get(candidate.userId) ?? null;

          // Cheap Stage-1 pre-filter using already-loaded candidate metadata,
          // batched Redis activity, and recent claim keys so off-hour/already-sent/
          // active/backoff users avoid loading their full 16-query workspace snapshot.
          const localHour = getLocalHour(nowMs, candidate.timezone);
          if (
            localHour < NUDGE_QUIET_END_HOUR ||
            localHour >= NUDGE_QUIET_START_HOUR
          ) {
            return {
              userId: candidate.userId,
              status: "skipped" as const,
              reason: "quiet_hours" as const,
            };
          }
          const targetLocalHour = resolveTargetLocalHour(
            candidate.prefs.preferredLocalHour,
            candidate.hasActiveHabits
          );
          if (localHour < targetLocalHour) {
            return {
              userId: candidate.userId,
              status: "skipped" as const,
              reason: "hour_mismatch" as const,
            };
          }
          const localDateKey = getLocalDateKey(nowMs, candidate.timezone);
          if (recentClaimedDatesMap.get(candidate.userId)?.has(localDateKey)) {
            return {
              userId: candidate.userId,
              status: "skipped" as const,
              reason: "already_sent_today" as const,
            };
          }
          if (
            lastActiveAt !== null &&
            nowMs - lastActiveAt < NUDGE_ACTIVE_SUPPRESSION_MS
          ) {
            return {
              userId: candidate.userId,
              status: "skipped" as const,
              reason: "recently_active" as const,
            };
          }
          if (
            candidate.prefs.nextEligibleAt !== null &&
            nowMs < candidate.prefs.nextEligibleAt
          ) {
            return {
              userId: candidate.userId,
              status: "skipped" as const,
              reason: "fatigue_backoff_active" as const,
            };
          }

          return await this.dispatchForUser(candidate.userId, {
            nowMs,
            lastActiveAt,
          });
        } catch {
          return {
            userId: candidate.userId,
            status: "transient_error" as const,
          };
        }
      }
    );

    let delivered = 0;
    let failedExpired = 0;
    let skipped = 0;
    const skippedByReason: Partial<Record<NudgeSuppressionReason, number>> = {};
    let alreadyClaimed = 0;
    let transientErrors = 0;

    for (const outcome of outcomes) {
      switch (outcome.status) {
        case "delivered":
          delivered += 1;
          break;
        case "failed_expired":
          failedExpired += 1;
          break;
        case "skipped": {
          skipped += 1;
          const reason = outcome.reason ?? "no_candidate";
          skippedByReason[reason] = (skippedByReason[reason] ?? 0) + 1;
          break;
        }
        case "already_claimed":
          alreadyClaimed += 1;
          break;
        case "transient_error":
          transientErrors += 1;
          break;
      }
    }

    return {
      candidatesChecked: candidates.length,
      delivered,
      failedExpired,
      skipped,
      skippedByReason,
      alreadyClaimed,
      transientErrors,
      lastUserId: candidates[candidates.length - 1]?.userId ?? null,
    };
  }

  /**
   * Runs Stages 2–4 read-only (bypassing Stage 1 hour/activity gates) so the
   * user sees what the deterministic algorithm would select right now.
   */
  async previewNudgeForUser(
    userId: string,
    overrides?: { tone?: NudgeTone; privacyMode?: boolean }
  ): Promise<NudgePreviewDto> {
    const nowMs = this.now();
    const context = await this.repo.loadUserNudgeContext(userId, nowMs);
    if (!context) {
      throw new NotFoundError("Workspace account not found.");
    }

    const tone = overrides?.tone ?? context.prefs.tone;
    const privacyMode = overrides?.privacyMode ?? context.prefs.privacyMode;
    const localDateKey = getLocalDateKey(nowMs, context.timezone);
    const hasActiveHabits = context.snapshot.habits.totalActiveCount > 0;
    const smartDefaultHour = resolveSmartDefaultHour(hasActiveHabits);
    const hasEveningCheckinOverlap =
      Boolean(context.snapshot.explicitEveningCheckinTime?.trim()) &&
      context.snapshot.habits.scheduledTodayCount > 0;

    let selected = selectAndRenderBestNudge({
      snapshot: context.snapshot,
      history: context.history,
      localDateKey,
      tone,
      privacyMode,
    });

    // If today's items are 100% done and celebration is on 7d cooldown, still show
    // a faithful read-only preview of the celebration card in Settings.
    if (!selected) {
      selected = selectAndRenderBestNudge({
        snapshot: context.snapshot,
        history: [],
        localDateKey,
        tone,
        privacyMode,
      });
    }

    if (!selected) {
      selected = selectAndRenderBestNudge({
        snapshot: {
          habits: {
            totalActiveCount: 0,
            scheduledTodayCount: 0,
            doneTodayCount: 0,
            remainingTodayCount: 0,
            topStreakAtRisk: null,
            topRemainingHabitTitle: null,
          },
          tasks: {
            totalOpenCount: 0,
            dueTodayCount: 0,
            overdueCount: 0,
            completedTodayCount: 0,
            topTaskTitle: null,
          },
          operationRuns: { staleInProgress: null },
          circle: {
            openReviewFriendName: null,
            openReviewCount: 0,
            pendingInviteCount: 0,
            pendingInviteSource: "inbox",
          },
          projects: { totalActiveCount: 0, sharedActive: null },
          notes: { totalCount: 0, sparkNote: null },
          activity14d: {
            habits: 0,
            tasks: 0,
            notes: 0,
            projects: 0,
            operations: 0,
          },
          explicitEveningCheckinTime: null,
        },
        history: [],
        localDateKey,
        tone,
        privacyMode,
      });
    }

    const winner = selected!;
    return {
      category: winner.rendered.category,
      templateKey: winner.rendered.templateKey,
      title: winner.rendered.title,
      body: winner.rendered.body,
      deepLink: winner.rendered.deepLink,
      score: winner.winner.score,
      tone,
      privacyMode,
      smartDefaultHour,
      hasActiveHabits,
      hasEveningCheckinOverlap,
    };
  }

  /**
   * Rate-limited (5 / 5 min) push-only test nudge. Never writes to
   * `system_nudge_logs`, never consumes the daily cap, and never affects streak.
   */
  async sendTestSystemNudge(
    userId: string
  ): Promise<{ preview: NudgePreviewDto; result: NotificationDispatchResult }> {
    const limitResult = await this.rateLimiter.limit(
      "system_nudge_test",
      userId
    );
    if (!limitResult.allowed) {
      throw new RateLimitError({
        message: `Test nudge rate limit reached. Try again in ${limitResult.retryAfterSeconds}s.`,
        retryAfterSeconds: limitResult.retryAfterSeconds,
        limit: limitResult.limit,
        remaining: limitResult.remaining,
        resetAtMs: limitResult.resetAtMs,
      });
    }

    const preview = await this.previewNudgeForUser(userId);
    const result = await this.webPushChannel.send({
      userId,
      type: "system_nudge_test",
      title: preview.title,
      body: preview.body,
      entityType: "system_nudge",
      entityId: "test-preview",
      deliveryKey: `system-nudge-test-${userId}-${this.now()}`,
      deepLink: preview.deepLink,
      url: preview.deepLink,
      tag: "daily-nudge-test",
      data: {
        type: "system_nudge",
        isTest: true,
        category: preview.category,
      },
    });

    return { preview, result };
  }

  async getAdminAnalytics(days: 7 | 30): Promise<AdminNudgeAnalyticsDto> {
    return this.repo.getAdminNudgeAnalytics(days, this.now());
  }

  async getUserDeliveryStatus(userId: string): Promise<UserNudgeStatusDto> {
    const nowMs = this.now();
    const [context, lastActiveAt] = await Promise.all([
      this.repo.loadUserNudgeContext(userId, nowMs),
      this.activityTracker.getLastActiveAt(userId),
    ]);
    if (!context) {
      throw new NotFoundError("Workspace account not found.");
    }

    const eligibility = evaluateNudgeEligibility({
      nowMs,
      timezone: context.timezone,
      hasActivePushSubscription: context.hasActivePushSubscription,
      prefs: context.prefs,
      hasActiveHabits: context.snapshot.habits.totalActiveCount > 0,
      scheduledHabitsTodayCount: context.snapshot.habits.scheduledTodayCount,
      explicitEveningCheckinTime: context.snapshot.explicitEveningCheckinTime,
      hasNudgeForToday: context.hasNudgeForToday,
      lastActiveAt,
    });

    const deliveredLogs = context.history.filter(
      (entry) => entry.deliveryStatus === "delivered"
    );
    const lastDeliveredAt = deliveredLogs[0]?.sentAt ?? null;
    const deliveredTodayAt =
      deliveredLogs.find(
        (entry) => entry.localDateKey === eligibility.localDateKey
      )?.sentAt ?? null;

    let reason: NudgeSuppressionReason | null = eligibility.eligible
      ? null
      : eligibility.reason;
    let eligibleNow = eligibility.eligible;

    if (eligibleNow) {
      const selected = selectAndRenderBestNudge({
        snapshot: context.snapshot,
        history: context.history,
        localDateKey: eligibility.localDateKey,
        tone: context.prefs.tone,
        privacyMode: context.prefs.privacyMode,
      });
      if (!selected) {
        eligibleNow = false;
        reason = "no_candidate";
      }
    }

    return {
      eligibleNow,
      reason,
      localDateKey: eligibility.localDateKey,
      localHour: eligibility.localHour,
      targetLocalHour: eligibility.targetLocalHour,
      timezone: context.timezone,
      lastActiveAt,
      lastDeliveredAt,
      deliveredTodayAt,
      explicitEveningCheckinTime: context.snapshot.explicitEveningCheckinTime,
    };
  }

  private async probeRedis(): Promise<{
    redisBackend: "upstash" | "local_redis" | "memory";
    redisStatus: "healthy" | "fallback" | "degraded";
    redisLatencyMs: number | null;
  }> {
    const backend = this.redisBackendResolver();
    if (backend.kind === "upstash") {
      try {
        const t0 = performance.now();
        await withProbeTimeout(backend.client.ping(), REDIS_PROBE_TIMEOUT_MS);
        return {
          redisBackend: "upstash",
          redisStatus: "healthy",
          redisLatencyMs: Math.max(0, Math.round(performance.now() - t0)),
        };
      } catch {
        return {
          redisBackend: "upstash",
          redisStatus: "degraded",
          redisLatencyMs: null,
        };
      }
    }

    if (backend.kind === "local_redis") {
      try {
        const t0 = performance.now();
        await withProbeTimeout(backend.client.ping(), REDIS_PROBE_TIMEOUT_MS);
        return {
          redisBackend: "local_redis",
          redisStatus: "healthy",
          redisLatencyMs: Math.max(0, Math.round(performance.now() - t0)),
        };
      } catch {
        return {
          redisBackend: "local_redis",
          redisStatus: "fallback",
          redisLatencyMs: null,
        };
      }
    }

    return {
      redisBackend: "memory",
      redisStatus: "fallback",
      redisLatencyMs: null,
    };
  }

  async getAdminPipelineDiagnostics(): Promise<AdminPipelineDiagnosticsDto> {
    const nowMs = this.now();
    const [remindersCounts, cronHeartbeats, lastSync, redisProbe] =
      await Promise.all([
        this.repo.getReminderPipelineCounts(nowMs),
        this.cronHeartbeats.listAll(),
        this.cronHeartbeats.getLastSyncAttempt
          ? this.cronHeartbeats.getLastSyncAttempt()
          : Promise.resolve(null),
        this.probeRedis(),
      ]);

    const syncHealth = analyzeInngestSyncHealth(cronHeartbeats, lastSync, nowMs);

    return {
      generatedAtMs: nowMs,
      inngest: getInngestRuntimeDiagnostics(),
      serveUrl: resolveInngestServeUrl(),
      syncHealth,
      vapidStatus: webPushTransport.configuration(),
      redisBackend: redisProbe.redisBackend,
      redisStatus: redisProbe.redisStatus,
      redisLatencyMs: redisProbe.redisLatencyMs,
      reminders: remindersCounts,
      cronHeartbeats,
    };
  }

  /**
   * Admin-only anonymized dry-run evaluating eligibility for the next top-of-hour
   * tick. Strictly returns aggregate counters with zero PII and zero titles.
   */
  async runAdminDryRun(nowMs?: number): Promise<AdminNudgeDryRunDto> {
    const baseNow = nowMs ?? this.now();
    // Evaluate at the next top-of-hour boundary to preview the upcoming cron tick
    const nextHourMs =
      Math.ceil((baseNow + 1) / (60 * 60 * 1000)) * (60 * 60 * 1000);

    const suppressedByReason: Partial<Record<NudgeSuppressionReason, number>> =
      {};
    const predictedByCategory: Partial<Record<SystemNudgeCategory, number>> =
      {};
    let totalPushUsers = 0;
    let eligibleNextTick = 0;
    let cursor: string | null = null;

    for (let page = 0; page < DRY_RUN_MAX_PAGES; page++) {
      const usersPage = await this.repo.listAllPushEnabledUsersPage(
        DRY_RUN_PAGE_SIZE,
        cursor
      );
      if (usersPage.length === 0) break;

      const activeMap = await this.activityTracker.getLastActiveBatch(
        usersPage.map((u) => u.userId)
      );

      await runWithConcurrency(usersPage, BATCH_USER_CONCURRENCY, async (row) => {
        totalPushUsers += 1;
        const context = await this.repo.loadUserNudgeContext(
          row.userId,
          nextHourMs
        );
        if (!context) return;

        const eligibility = evaluateNudgeEligibility({
          nowMs: nextHourMs,
          timezone: context.timezone,
          hasActivePushSubscription: context.hasActivePushSubscription,
          prefs: context.prefs,
          hasActiveHabits: context.snapshot.habits.totalActiveCount > 0,
          scheduledHabitsTodayCount: context.snapshot.habits.scheduledTodayCount,
          explicitEveningCheckinTime: context.snapshot.explicitEveningCheckinTime,
          hasNudgeForToday: context.hasNudgeForToday,
          lastActiveAt: activeMap.get(row.userId) ?? null,
        });

        if (!eligibility.eligible) {
          suppressedByReason[eligibility.reason] =
            (suppressedByReason[eligibility.reason] ?? 0) + 1;
          return;
        }

        const selected = selectAndRenderBestNudge({
          snapshot: context.snapshot,
          history: context.history,
          localDateKey: eligibility.localDateKey,
          tone: context.prefs.tone,
          privacyMode: context.prefs.privacyMode,
        });

        if (!selected) {
          suppressedByReason.no_candidate =
            (suppressedByReason.no_candidate ?? 0) + 1;
          return;
        }

        eligibleNextTick += 1;
        const cat = selected.rendered.category;
        predictedByCategory[cat] = (predictedByCategory[cat] ?? 0) + 1;
      });

      cursor = usersPage[usersPage.length - 1]?.userId ?? null;
      if (usersPage.length < DRY_RUN_PAGE_SIZE || !cursor) break;
    }

    return {
      evaluatedAtMs: nextHourMs,
      totalPushUsers,
      eligibleNextTick,
      suppressedByReason,
      predictedByCategory,
    };
  }
}

export const systemNudgeService = new SystemNudgeService();
