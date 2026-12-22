import { fromZonedTime } from "date-fns-tz";
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type {
  AdminNudgeAnalyticsDto,
  AdminNudgeCategoryRow,
  AdminNudgeDailyPoint,
  NudgeTone,
  SystemNudgeCategory,
  UpdateNudgePreferencesInput,
  UserNudgePreferencesDto,
} from "@repo/contracts";
import { SYSTEM_NUDGE_CATEGORIES } from "@repo/contracts";
import {
  evaluateCommentWindow,
  resolveEffectivePolicy,
} from "@repo/core/domain/comment-window-policy";
import {
  addDaysToDateKey,
  computeHabitStreaks,
  getLocalDateKey,
  isHabitScheduledOnDate,
  needsHabitCheckIn,
  parseScheduledDaysJson,
} from "@repo/core/domain/habit-analytics";
import type {
  NudgeBackoffState,
  NudgeHistoryEntry,
  NudgePreferenceSnapshot,
  NudgeWorkspaceSnapshot,
} from "@repo/core/domain/nudge-engine";
import { db, withDbRetry, type AppDatabase } from "@repo/db";
import {
  habitLogs,
  habitMonitorRequests,
  habitMonitors,
  habits,
  habitTrackerSettings,
  notes,
  operationInvitations,
  operationRuns,
  operationRunSteps,
  operations,
  projectActivities,
  projectInvitations,
  projectMembers,
  projects,
  pushSubscriptions,
  reminders,
  systemNudgeLogs,
  tasks,
  userNudgePreferences,
  users,
  type SystemNudgeLogRecord,
  type UserNudgePreferencesRecord,
} from "@repo/db/schema";

const DAY_MS = 24 * 60 * 60 * 1000;
const FOURTEEN_DAYS_MS = 14 * DAY_MS;

export interface PushCandidateUserRow {
  userId: string;
  email: string;
  timezone: string;
  hasActiveHabits: boolean;
  prefs: NudgePreferenceSnapshot;
}

export interface ReminderPipelineCounts {
  scheduledUpcomingCount: number;
  overdueScheduledCount: number;
  undispatchedCount: number;
  activePushSubscriptionsCount: number;
}

export interface UserNudgeContextData {
  userId: string;
  email: string;
  timezone: string;
  hasActivePushSubscription: boolean;
  prefs: UserNudgePreferencesDto;
  snapshot: NudgeWorkspaceSnapshot;
  history: NudgeHistoryEntry[];
  hasNudgeForToday: boolean;
}

export interface ClaimDailyNudgeInput {
  userId: string;
  localDateKey: string;
  category: SystemNudgeCategory;
  templateKey: string;
  deepLink: string;
  sentAt: number;
}

export interface MarkNudgeOpenedResult {
  owned: boolean;
  attributed: boolean;
}

export interface NudgeRepository {
  ensureUserPreferences(userId: string): Promise<UserNudgePreferencesDto>;
  getUserPreferences(userId: string): Promise<UserNudgePreferencesDto | null>;
  updateUserPreferences(
    userId: string,
    patch: UpdateNudgePreferencesInput,
    nowMs?: number
  ): Promise<UserNudgePreferencesDto>;
  resumeAutoPausedNudges(
    userId: string,
    nowMs?: number
  ): Promise<UserNudgePreferencesDto>;
  recordUserReturn(userId: string, nowMs?: number): Promise<boolean>;
  listPushEligibleCandidatesPage(
    limit: number,
    afterUserId?: string | null
  ): Promise<PushCandidateUserRow[]>;
  listAllPushEnabledUsersPage(
    limit: number,
    afterUserId?: string | null
  ): Promise<PushCandidateUserRow[]>;
  loadUserNudgeContext(
    userId: string,
    nowMs?: number
  ): Promise<UserNudgeContextData | null>;
  claimDailyNudgeSlot(
    input: ClaimDailyNudgeInput
  ): Promise<SystemNudgeLogRecord | null>;
  finalizeDeliveredNudge(
    userId: string,
    logId: string,
    backoff: NudgeBackoffState,
    nowMs: number
  ): Promise<void>;
  markNudgeFailedExpired(userId: string, logId: string): Promise<void>;
  releaseTransientClaim(userId: string, logId: string): Promise<void>;
  listRecentClaimedDateKeysByUsers(
    userIds: readonly string[],
    sinceMs: number
  ): Promise<Map<string, Set<string>>>;
  getReminderPipelineCounts(nowMs?: number): Promise<ReminderPipelineCounts>;
  markNudgeOpened(
    userId: string,
    nudgeId: string,
    nowMs?: number
  ): Promise<MarkNudgeOpenedResult>;
  getAdminNudgeAnalytics(
    days: 7 | 30,
    nowMs?: number
  ): Promise<AdminNudgeAnalyticsDto>;
}

function toPrefsDto(row: UserNudgePreferencesRecord): UserNudgePreferencesDto {
  return {
    userId: row.userId,
    enabled: row.enabled,
    preferredLocalHour: row.preferredLocalHour ?? null,
    tone: row.tone,
    privacyMode: row.privacyMode,
    ignoredStreak: row.ignoredStreak,
    nextEligibleAt: row.nextEligibleAt ?? null,
    autoPausedAt: row.autoPausedAt ?? null,
    updatedAt: row.updatedAt,
  };
}

function defaultPrefsDto(userId: string, nowMs: number): UserNudgePreferencesDto {
  return {
    userId,
    enabled: true,
    preferredLocalHour: null,
    tone: "balanced",
    privacyMode: false,
    ignoredStreak: 0,
    nextEligibleAt: null,
    autoPausedAt: null,
    updatedAt: nowMs,
  };
}

function normalizeTimezone(timezone: string | null | undefined): string {
  const trimmed = timezone?.trim();
  if (!trimmed) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return trimmed;
  } catch {
    return "UTC";
  }
}

function getLocalDayBoundsUtc(
  localDateKey: string,
  timezone: string
): { startMs: number; endMs: number } {
  const tz = normalizeTimezone(timezone);
  const nextDateKey = addDaysToDateKey(localDateKey, 1);
  try {
    const startMs = fromZonedTime(`${localDateKey}T00:00:00`, tz).getTime();
    const endMs = fromZonedTime(`${nextDateKey}T00:00:00`, tz).getTime();
    if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs) {
      return { startMs, endMs };
    }
  } catch {
    // Fall back to UTC boundaries if date-fns-tz cannot resolve the zone
  }
  const startMs = Date.parse(`${localDateKey}T00:00:00.000Z`);
  return { startMs, endMs: startMs + DAY_MS };
}

export class DrizzleNudgeRepository implements NudgeRepository {
  constructor(private readonly database: AppDatabase = db) {}

  async ensureUserPreferences(userId: string): Promise<UserNudgePreferencesDto> {
    const nowMs = Date.now();
    await withDbRetry(() =>
      this.database
        .insert(userNudgePreferences)
        .values({
          userId,
          enabled: true,
          preferredLocalHour: null,
          tone: "balanced",
          privacyMode: false,
          ignoredStreak: 0,
          nextEligibleAt: null,
          autoPausedAt: null,
          updatedAt: nowMs,
        })
        .onConflictDoNothing({ target: userNudgePreferences.userId })
    );

    const [row] = await this.database
      .select()
      .from(userNudgePreferences)
      .where(eq(userNudgePreferences.userId, userId))
      .limit(1);

    return row ? toPrefsDto(row) : defaultPrefsDto(userId, nowMs);
  }

  async getUserPreferences(
    userId: string
  ): Promise<UserNudgePreferencesDto | null> {
    const [row] = await this.database
      .select()
      .from(userNudgePreferences)
      .where(eq(userNudgePreferences.userId, userId))
      .limit(1);

    return row ? toPrefsDto(row) : null;
  }

  async updateUserPreferences(
    userId: string,
    patch: UpdateNudgePreferencesInput,
    nowMs = Date.now()
  ): Promise<UserNudgePreferencesDto> {
    await this.ensureUserPreferences(userId);

    const setValues: Partial<typeof userNudgePreferences.$inferInsert> = {
      updatedAt: nowMs,
    };
    if (patch.enabled !== undefined) {
      setValues.enabled = patch.enabled;
      if (patch.enabled) {
        // Explicit re-enable also clears any lingering fatigue auto-pause
        setValues.autoPausedAt = null;
        setValues.ignoredStreak = 0;
        setValues.nextEligibleAt = null;
      }
    }
    if (patch.preferredLocalHour !== undefined) {
      setValues.preferredLocalHour = patch.preferredLocalHour;
    }
    if (patch.tone !== undefined) {
      setValues.tone = patch.tone;
    }
    if (patch.privacyMode !== undefined) {
      setValues.privacyMode = patch.privacyMode;
    }

    const [updated] = await withDbRetry(() =>
      this.database
        .update(userNudgePreferences)
        .set(setValues)
        .where(eq(userNudgePreferences.userId, userId))
        .returning()
    );

    return updated ? toPrefsDto(updated) : await this.ensureUserPreferences(userId);
  }

  async resumeAutoPausedNudges(
    userId: string,
    nowMs = Date.now()
  ): Promise<UserNudgePreferencesDto> {
    await this.ensureUserPreferences(userId);
    const [updated] = await withDbRetry(() =>
      this.database
        .update(userNudgePreferences)
        .set({
          ignoredStreak: 0,
          nextEligibleAt: null,
          autoPausedAt: null,
          updatedAt: nowMs,
        })
        .where(eq(userNudgePreferences.userId, userId))
        .returning()
    );
    return updated ? toPrefsDto(updated) : await this.ensureUserPreferences(userId);
  }

  async recordUserReturn(userId: string, nowMs = Date.now()): Promise<boolean> {
    // Only writes when backoff/auto-pause state is non-zero; NEVER alters manual `enabled`.
    const updated = await withDbRetry(() =>
      this.database
        .update(userNudgePreferences)
        .set({
          ignoredStreak: 0,
          nextEligibleAt: null,
          autoPausedAt: null,
          updatedAt: nowMs,
        })
        .where(
          and(
            eq(userNudgePreferences.userId, userId),
            or(
              gt(userNudgePreferences.ignoredStreak, 0),
              isNotNull(userNudgePreferences.nextEligibleAt),
              isNotNull(userNudgePreferences.autoPausedAt)
            )
          )
        )
        .returning({ userId: userNudgePreferences.userId })
    );
    return updated.length > 0;
  }

  async listPushEligibleCandidatesPage(
    limit: number,
    afterUserId: string | null = null
  ): Promise<PushCandidateUserRow[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const conditions = [
      eq(users.isSuspended, false),
      sql`EXISTS (SELECT 1 FROM ${pushSubscriptions} WHERE ${pushSubscriptions.userId} = ${users.id})`,
      sql`COALESCE(${userNudgePreferences.enabled}, 1) = 1`,
      isNull(userNudgePreferences.autoPausedAt),
    ];
    if (afterUserId) {
      conditions.push(gt(users.id, afterUserId));
    }

    const rows = await this.database
      .select({
        userId: users.id,
        email: users.email,
        timezone: users.timezone,
        hasActiveHabits: sql<number>`EXISTS (SELECT 1 FROM ${habits} WHERE ${habits.userId} = ${users.id} AND ${habits.isArchived} = 0)`,
        enabled: userNudgePreferences.enabled,
        preferredLocalHour: userNudgePreferences.preferredLocalHour,
        tone: userNudgePreferences.tone,
        privacyMode: userNudgePreferences.privacyMode,
        ignoredStreak: userNudgePreferences.ignoredStreak,
        nextEligibleAt: userNudgePreferences.nextEligibleAt,
        autoPausedAt: userNudgePreferences.autoPausedAt,
      })
      .from(users)
      .leftJoin(userNudgePreferences, eq(userNudgePreferences.userId, users.id))
      .where(and(...conditions))
      .orderBy(asc(users.id))
      .limit(safeLimit);

    return rows.map((row) => ({
      userId: row.userId,
      email: row.email,
      timezone: normalizeTimezone(row.timezone),
      hasActiveHabits: Boolean(row.hasActiveHabits),
      prefs: {
        enabled: row.enabled ?? true,
        preferredLocalHour: row.preferredLocalHour ?? null,
        tone: (row.tone ?? "balanced") as NudgeTone,
        privacyMode: row.privacyMode ?? false,
        ignoredStreak: row.ignoredStreak ?? 0,
        nextEligibleAt: row.nextEligibleAt ?? null,
        autoPausedAt: row.autoPausedAt ?? null,
      },
    }));
  }

  async listAllPushEnabledUsersPage(
    limit: number,
    afterUserId: string | null = null
  ): Promise<PushCandidateUserRow[]> {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const conditions = [
      eq(users.isSuspended, false),
      sql`EXISTS (SELECT 1 FROM ${pushSubscriptions} WHERE ${pushSubscriptions.userId} = ${users.id})`,
    ];
    if (afterUserId) {
      conditions.push(gt(users.id, afterUserId));
    }

    const rows = await this.database
      .select({
        userId: users.id,
        email: users.email,
        timezone: users.timezone,
        hasActiveHabits: sql<number>`EXISTS (SELECT 1 FROM ${habits} WHERE ${habits.userId} = ${users.id} AND ${habits.isArchived} = 0)`,
        enabled: userNudgePreferences.enabled,
        preferredLocalHour: userNudgePreferences.preferredLocalHour,
        tone: userNudgePreferences.tone,
        privacyMode: userNudgePreferences.privacyMode,
        ignoredStreak: userNudgePreferences.ignoredStreak,
        nextEligibleAt: userNudgePreferences.nextEligibleAt,
        autoPausedAt: userNudgePreferences.autoPausedAt,
      })
      .from(users)
      .leftJoin(userNudgePreferences, eq(userNudgePreferences.userId, users.id))
      .where(and(...conditions))
      .orderBy(asc(users.id))
      .limit(safeLimit);

    return rows.map((row) => ({
      userId: row.userId,
      email: row.email,
      timezone: normalizeTimezone(row.timezone),
      hasActiveHabits: Boolean(row.hasActiveHabits),
      prefs: {
        enabled: row.enabled ?? true,
        preferredLocalHour: row.preferredLocalHour ?? null,
        tone: (row.tone ?? "balanced") as NudgeTone,
        privacyMode: row.privacyMode ?? false,
        ignoredStreak: row.ignoredStreak ?? 0,
        nextEligibleAt: row.nextEligibleAt ?? null,
        autoPausedAt: row.autoPausedAt ?? null,
      },
    }));
  }

  async loadUserNudgeContext(
    userId: string,
    nowMs = Date.now()
  ): Promise<UserNudgeContextData | null> {
    const [userRow] = await this.database
      .select({
        id: users.id,
        email: users.email,
        timezone: users.timezone,
        isSuspended: users.isSuspended,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!userRow || userRow.isSuspended) return null;

    const timezone = normalizeTimezone(userRow.timezone);
    const localDateKey = getLocalDateKey(nowMs, timezone);
    const { startMs: localDayStartMs, endMs: localDayEndMs } =
      getLocalDayBoundsUtc(localDateKey, timezone);
    const fourteenDaysAgoMs = nowMs - FOURTEEN_DAYS_MS;
    const fourteenDaysAgoDateKey = addDaysToDateKey(localDateKey, -14);
    const sixtyDaysAgoDateKey = addDaysToDateKey(localDateKey, -60);
    const sevenDaysAgoMs = nowMs - 7 * DAY_MS;
    const oneDayAgoMs = nowMs - DAY_MS;

    // Due counts follow the Today page (own tasks in projects the user can still open), since that is where a nudge leads.
    const ownTask = eq(tasks.userId, userId);
    const isOpenTask = sql`${tasks.status} IN ('todo', 'in_progress')`;
    const readableTask = or(
      isNull(tasks.projectId),
      inArray(
        tasks.projectId,
        this.database.select({ id: projectMembers.projectId }).from(projectMembers).where(eq(projectMembers.userId, userId))
      )
    );

    const [
      pushCountRows,
      prefsRows,
      habitSettingsRows,
      activeHabits,
      recentHabitLogs,
      taskCountRows,
      topTaskRows,
      userNotes,
      scheduledNoteReminders,
      userProjectMemberships,
      inProgressRuns,
      recentOpActivityRows,
      activeMonitorsAsWatcher,
      pendingProjectInvites,
      pendingMonitorReqs,
      pendingOpInvites,
      recentNudgeLogs,
    ] = await Promise.all([
      this.database
        .select({ total: count() })
        .from(pushSubscriptions)
        .where(eq(pushSubscriptions.userId, userId)),
      this.database
        .select()
        .from(userNudgePreferences)
        .where(eq(userNudgePreferences.userId, userId))
        .limit(1),
      this.database
        .select({
          eveningCheckinTime: habitTrackerSettings.eveningCheckinTime,
          weekStartsOn: habitTrackerSettings.weekStartsOn,
        })
        .from(habitTrackerSettings)
        .where(eq(habitTrackerSettings.userId, userId))
        .limit(1),
      this.database
        .select({
          id: habits.id,
          title: habits.title,
          cadenceType: habits.cadenceType,
          scheduledDaysJson: habits.scheduledDaysJson,
          weeklyTargetCount: habits.weeklyTargetCount,
          startDate: habits.startDate,
        })
        .from(habits)
        .where(and(eq(habits.userId, userId), eq(habits.isArchived, false)))
        .orderBy(asc(habits.position), asc(habits.id)),
      this.database
        .select({
          habitId: habitLogs.habitId,
          dateKey: habitLogs.dateKey,
          status: habitLogs.status,
        })
        .from(habitLogs)
        .where(
          and(
            eq(habitLogs.userId, userId),
            gte(habitLogs.dateKey, sixtyDaysAgoDateKey),
            lte(habitLogs.dateKey, localDateKey)
          )
        ),
      // Counted in SQL: a row window would silently drop due tasks in a large workspace.
      this.database
        .select({
          totalOpen: sql<number>`COALESCE(SUM(${isOpenTask}), 0)`,
          overdue: sql<number>`COALESCE(SUM(${isOpenTask} AND ${ownTask} AND ${tasks.dueAt} < ${localDayStartMs}), 0)`,
          dueToday: sql<number>`COALESCE(SUM(${isOpenTask} AND ${ownTask} AND ${tasks.dueAt} >= ${localDayStartMs} AND ${tasks.dueAt} < ${localDayEndMs}), 0)`,
          completedToday: sql<number>`COALESCE(SUM(${tasks.status} = 'done' AND ${tasks.completedAt} >= ${localDayStartMs} AND ${tasks.completedAt} < ${localDayEndMs}), 0)`,
          recentlyActive: sql<number>`COALESCE(SUM(${tasks.updatedAt} >= ${fourteenDaysAgoMs}), 0)`,
        })
        .from(tasks)
        .where(and(or(ownTask, eq(tasks.assigneeId, userId)), readableTask, ne(tasks.status, "archived"))),
      this.database
        .select({ title: tasks.title })
        .from(tasks)
        .where(and(ownTask, readableTask, inArray(tasks.status, ["todo", "in_progress"]), lt(tasks.dueAt, localDayEndMs)))
        .orderBy(
          desc(sql`${tasks.dueAt} < ${localDayStartMs}`),
          sql`CASE ${tasks.priority} WHEN 'high' THEN 0 WHEN 'medium' THEN 1 WHEN 'low' THEN 2 ELSE 3 END`,
          asc(tasks.dueAt)
        )
        .limit(1),
      // Strictly metadata ONLY — never read raw `notes.content`
      this.database
        .select({
          id: notes.id,
          title: notes.title,
          isPinned: notes.isPinned,
          updatedAt: notes.updatedAt,
        })
        .from(notes)
        .where(eq(notes.userId, userId))
        .orderBy(desc(notes.isPinned), desc(notes.updatedAt))
        .limit(50),
      this.database
        .select({ noteId: reminders.noteId })
        .from(reminders)
        .where(
          and(
            eq(reminders.userId, userId),
            isNotNull(reminders.noteId),
            inArray(reminders.status, ["scheduled", "pending_far", "snoozed"])
          )
        ),
      this.database
        .select({
          projectId: projects.id,
          projectName: projects.name,
          updatedAt: projects.updatedAt,
        })
        .from(projectMembers)
        .innerJoin(projects, eq(projects.id, projectMembers.projectId))
        .where(
          and(
            eq(projectMembers.userId, userId),
            eq(projects.isArchived, false)
          )
        ),
      this.database
        .select({
          runId: operationRuns.id,
          operationTitle: operations.title,
          runTitle: operationRuns.title,
          updatedAt: operationRuns.updatedAt,
        })
        .from(operationRuns)
        .innerJoin(operations, eq(operations.id, operationRuns.operationId))
        .where(
          and(
            eq(operationRuns.runnerId, userId),
            eq(operationRuns.status, "in_progress"),
            lte(operationRuns.updatedAt, oneDayAgoMs),
            gte(operationRuns.updatedAt, sevenDaysAgoMs)
          )
        )
        .orderBy(desc(operationRuns.updatedAt))
        .limit(5),
      this.database
        .select({ total: count() })
        .from(operationRuns)
        .where(
          and(
            eq(operationRuns.runnerId, userId),
            gte(operationRuns.updatedAt, fourteenDaysAgoMs)
          )
        ),
      this.database
        .select({
          monitorId: habitMonitors.id,
          ownerId: habitMonitors.ownerId,
          ownerName: users.name,
          ownerTimezone: users.timezone,
          useCustomPolicy: habitMonitors.useCustomPolicy,
          customCommentMode: habitMonitors.customCommentMode,
          customWindowStartDay: habitMonitors.customWindowStartDay,
          customWindowStartTime: habitMonitors.customWindowStartTime,
          customWindowEndDay: habitMonitors.customWindowEndDay,
          customWindowEndTime: habitMonitors.customWindowEndTime,
          customIntervalDays: habitMonitors.customIntervalDays,
          customIntervalAnchorDate: habitMonitors.customIntervalAnchorDate,
          customIntervalOpenHours: habitMonitors.customIntervalOpenHours,
          customAllowReactionsWhenLocked:
            habitMonitors.customAllowReactionsWhenLocked,
          defaultCommentMode: habitTrackerSettings.defaultCommentMode,
          defaultWindowStartDay: habitTrackerSettings.defaultWindowStartDay,
          defaultWindowStartTime: habitTrackerSettings.defaultWindowStartTime,
          defaultWindowEndDay: habitTrackerSettings.defaultWindowEndDay,
          defaultWindowEndTime: habitTrackerSettings.defaultWindowEndTime,
          defaultIntervalDays: habitTrackerSettings.defaultIntervalDays,
          defaultIntervalAnchorDate:
            habitTrackerSettings.defaultIntervalAnchorDate,
          defaultIntervalOpenHours:
            habitTrackerSettings.defaultIntervalOpenHours,
          allowReactionsWhenLocked:
            habitTrackerSettings.allowReactionsWhenLocked,
        })
        .from(habitMonitors)
        .innerJoin(users, eq(users.id, habitMonitors.ownerId))
        .leftJoin(
          habitTrackerSettings,
          eq(habitTrackerSettings.userId, habitMonitors.ownerId)
        )
        .where(
          and(
            eq(habitMonitors.monitorUserId, userId),
            eq(habitMonitors.status, "active")
          )
        )
        .limit(25),
      this.database
        .select({ total: count() })
        .from(projectInvitations)
        .where(
          and(
            sql`LOWER(${projectInvitations.email}) = ${userRow.email.toLowerCase()}`,
            eq(projectInvitations.status, "pending"),
            gt(projectInvitations.expiresAt, nowMs)
          )
        ),
      this.database
        .select({ total: count() })
        .from(habitMonitorRequests)
        .where(
          and(
            or(
              eq(habitMonitorRequests.targetUserId, userId),
              sql`LOWER(${habitMonitorRequests.targetEmail}) = ${userRow.email.toLowerCase()}`
            ),
            eq(habitMonitorRequests.status, "pending"),
            gt(habitMonitorRequests.expiresAt, nowMs)
          )
        ),
      this.database
        .select({ total: count() })
        .from(operationInvitations)
        .where(
          and(
            or(
              eq(operationInvitations.targetUserId, userId),
              sql`LOWER(${operationInvitations.targetEmail}) = ${userRow.email.toLowerCase()}`
            ),
            eq(operationInvitations.status, "pending"),
            gt(operationInvitations.expiresAt, nowMs)
          )
        ),
      this.database
        .select({
          localDateKey: systemNudgeLogs.localDateKey,
          category: systemNudgeLogs.category,
          templateKey: systemNudgeLogs.templateKey,
          deliveryStatus: systemNudgeLogs.deliveryStatus,
          sentAt: systemNudgeLogs.sentAt,
          clickedAt: systemNudgeLogs.clickedAt,
        })
        .from(systemNudgeLogs)
        .where(
          and(
            eq(systemNudgeLogs.userId, userId),
            gte(systemNudgeLogs.sentAt, nowMs - 30 * DAY_MS)
          )
        )
        .orderBy(desc(systemNudgeLogs.sentAt)),
    ]);

    // 1. Habits summary & streaks
    const weekStartsOn = (habitSettingsRows[0]?.weekStartsOn === 0 ? 0 : 1) as
      | 0
      | 1;
    const logsByHabit = new Map<
      string,
      Map<string, "done" | "missed" | "skipped">
    >();
    let habitsActivity14d = 0;

    for (const log of recentHabitLogs) {
      if (log.dateKey >= fourteenDaysAgoDateKey) {
        habitsActivity14d += 1;
      }
      let map = logsByHabit.get(log.habitId);
      if (!map) {
        map = new Map();
        logsByHabit.set(log.habitId, map);
      }
      map.set(log.dateKey, log.status);
    }

    let scheduledTodayCount = 0;
    let doneTodayCount = 0;
    let remainingTodayCount = 0;
    let topStreakAtRisk: { title: string; streakDays: number } | null = null;
    let topRemainingHabitTitle: string | null = null;

    for (const habit of activeHabits) {
      const scheduledDays = parseScheduledDaysJson(habit.scheduledDaysJson);
      const habitLogMap = logsByHabit.get(habit.id) ?? new Map();
      const todayStatus = habitLogMap.get(localDateKey);
      const cadence = {
        cadenceType: habit.cadenceType,
        scheduledDays,
        startDate: habit.startDate,
        weeklyTargetCount: habit.weeklyTargetCount ?? null,
      };
      // A weekly habit whose target is already met asks nothing more of today.
      const countsToday = todayStatus !== undefined
        ? isHabitScheduledOnDate(cadence, localDateKey)
        : needsHabitCheckIn(cadence, habitLogMap, localDateKey, weekStartsOn);
      if (!countsToday) continue;

      scheduledTodayCount += 1;

      if (todayStatus === "done" || todayStatus === "skipped") {
        doneTodayCount += 1;
        continue;
      }
      if (todayStatus === "missed") {
        // Already explicitly logged as missed today; do not nag again
        continue;
      }

      remainingTodayCount += 1;
      if (!topRemainingHabitTitle) {
        topRemainingHabitTitle = habit.title;
      }

      const streak = computeHabitStreaks(
        {
          id: habit.id,
          title: habit.title,
          cadenceType: habit.cadenceType,
          scheduledDays,
          weeklyTargetCount: habit.weeklyTargetCount ?? null,
          startDate: habit.startDate,
        },
        habitLogMap,
        localDateKey,
        weekStartsOn
      );
      if (
        streak.streakUnit === "days" &&
        streak.currentStreak >= 3 &&
        (!topStreakAtRisk || streak.currentStreak > topStreakAtRisk.streakDays)
      ) {
        topStreakAtRisk = {
          title: habit.title,
          streakDays: streak.currentStreak,
        };
      }
    }

    // 2. Tasks summary
    const taskCounts = taskCountRows[0];
    const totalOpenCount = Number(taskCounts?.totalOpen ?? 0);
    const dueTodayCount = Number(taskCounts?.dueToday ?? 0);
    const overdueCount = Number(taskCounts?.overdue ?? 0);
    const completedTodayCount = Number(taskCounts?.completedToday ?? 0);
    const tasksActivity14d = Number(taskCounts?.recentlyActive ?? 0);
    const topTaskTitle = topTaskRows[0]?.title ?? null;

    // 3. Operation runs summary
    let staleInProgress: NudgeWorkspaceSnapshot["operationRuns"]["staleInProgress"] =
      null;
    const candidateRun = inProgressRuns[0];
    if (candidateRun) {
      const steps = await this.database
        .select({ status: operationRunSteps.status })
        .from(operationRunSteps)
        .where(eq(operationRunSteps.runId, candidateRun.runId));

      const totalSteps = Math.max(1, steps.length);
      const completedSteps = steps.filter(
        (s) => s.status === "done" || s.status === "skipped"
      ).length;
      const untouchedDays = Math.max(
        1,
        Math.floor((nowMs - candidateRun.updatedAt) / DAY_MS)
      );

      staleInProgress = {
        runId: candidateRun.runId,
        operationTitle: candidateRun.operationTitle || candidateRun.runTitle,
        completedSteps,
        totalSteps,
        untouchedDays,
      };
    }

    // 4. Circle social (open review windows + pending invites)
    let openReviewCount = 0;
    let openReviewFriendName: string | null = null;
    for (const monitor of activeMonitorsAsWatcher) {
      const policy = resolveEffectivePolicy(
        {
          defaultCommentMode: monitor.defaultCommentMode ?? "weekly_window",
          defaultWindowStartDay: monitor.defaultWindowStartDay ?? 6,
          defaultWindowStartTime: monitor.defaultWindowStartTime ?? "00:00",
          defaultWindowEndDay: monitor.defaultWindowEndDay ?? 0,
          defaultWindowEndTime: monitor.defaultWindowEndTime ?? "23:59",
          defaultIntervalDays: monitor.defaultIntervalDays ?? null,
          defaultIntervalAnchorDate: monitor.defaultIntervalAnchorDate ?? null,
          defaultIntervalOpenHours: monitor.defaultIntervalOpenHours ?? 24,
          allowReactionsWhenLocked: monitor.allowReactionsWhenLocked ?? true,
        },
        monitor
      );
      const state = evaluateCommentWindow(
        policy,
        monitor.ownerTimezone || "UTC",
        nowMs
      );
      if (state.isOpen && policy.mode !== "anytime") {
        openReviewCount += 1;
        if (!openReviewFriendName) {
          openReviewFriendName = monitor.ownerName;
        }
      }
    }

    const pendingProjectInviteCount = pendingProjectInvites[0]?.total ?? 0;
    const pendingMonitorInviteCount = pendingMonitorReqs[0]?.total ?? 0;
    const pendingOpInviteCount = pendingOpInvites[0]?.total ?? 0;
    const pendingInviteCount =
      pendingProjectInviteCount +
      pendingMonitorInviteCount +
      pendingOpInviteCount;
    const pendingInviteSource: "circle" | "inbox" =
      pendingMonitorInviteCount > 0 ? "circle" : "inbox";

    // 5. Shared projects summary
    let sharedActive: NudgeWorkspaceSnapshot["projects"]["sharedActive"] = null;
    let projectsActivity14d = 0;
    if (userProjectMemberships.length > 0) {
      const projectIds = userProjectMemberships.map((p) => p.projectId);
      const [memberCounts, recentActivities, sharedOpenTasks] =
        await Promise.all([
          this.database
            .select({
              projectId: projectMembers.projectId,
              total: count(),
            })
            .from(projectMembers)
            .where(inArray(projectMembers.projectId, projectIds))
            .groupBy(projectMembers.projectId),
          this.database
            .select({
              projectId: projectActivities.projectId,
              actorId: projectActivities.actorId,
              createdAt: projectActivities.createdAt,
            })
            .from(projectActivities)
            .where(
              and(
                inArray(projectActivities.projectId, projectIds),
                gte(projectActivities.createdAt, fourteenDaysAgoMs)
              )
            )
            .orderBy(desc(projectActivities.createdAt))
            .limit(100),
          this.database
            .select({
              projectId: tasks.projectId,
              total: count(),
            })
            .from(tasks)
            .where(
              and(
                inArray(tasks.projectId, projectIds),
                inArray(tasks.status, ["todo", "in_progress"]),
                or(eq(tasks.assigneeId, userId), isNull(tasks.assigneeId))
              )
            )
            .groupBy(tasks.projectId),
        ]);

      projectsActivity14d = recentActivities.filter(
        (act) => act.actorId === userId
      ).length;

      const memberCountByProject = new Map(
        memberCounts.map((row) => [row.projectId, row.total])
      );
      const openTasksByProject = new Map(
        sharedOpenTasks
          .filter((row) => row.projectId !== null)
          .map((row) => [row.projectId!, row.total])
      );
      const teammateActivityProjects = new Set(
        recentActivities
          .filter(
            (act) => act.actorId !== userId && act.createdAt >= sevenDaysAgoMs
          )
          .map((act) => act.projectId)
      );

      for (const proj of userProjectMemberships) {
        if ((memberCountByProject.get(proj.projectId) ?? 0) < 2) continue;
        const openCount = openTasksByProject.get(proj.projectId) ?? 0;
        const hasTeammateActivity = teammateActivityProjects.has(proj.projectId);
        if (openCount > 0 || hasTeammateActivity) {
          if (
            !sharedActive ||
            (hasTeammateActivity && !sharedActive.hasTeammateActivity) ||
            openCount > sharedActive.openCount
          ) {
            sharedActive = {
              projectId: proj.projectId,
              projectName: proj.projectName,
              openCount,
              hasTeammateActivity,
            };
          }
        }
      }
    }

    // 6. Notes summary (metadata only)
    const scheduledNoteIds = new Set(
      scheduledNoteReminders
        .map((r) => r.noteId)
        .filter((id): id is string => id !== null)
    );
    const notesActivity14d = userNotes.filter(
      (note) => note.updatedAt >= fourteenDaysAgoMs
    ).length;
    const sparkCandidate =
      userNotes.find((note) => !scheduledNoteIds.has(note.id)) ?? null;

    const history: NudgeHistoryEntry[] = recentNudgeLogs.map((log) => ({
      localDateKey: log.localDateKey,
      category: log.category,
      templateKey: log.templateKey,
      deliveryStatus: log.deliveryStatus,
      sentAt: log.sentAt,
      clickedAt: log.clickedAt ?? null,
    }));

    const hasNudgeForToday = history.some(
      (entry) => entry.localDateKey === localDateKey
    );

    const prefs = prefsRows[0]
      ? toPrefsDto(prefsRows[0])
      : defaultPrefsDto(userId, nowMs);

    return {
      userId: userRow.id,
      email: userRow.email,
      timezone,
      hasActivePushSubscription: (pushCountRows[0]?.total ?? 0) > 0,
      prefs,
      snapshot: {
        habits: {
          totalActiveCount: activeHabits.length,
          scheduledTodayCount,
          doneTodayCount,
          remainingTodayCount,
          topStreakAtRisk,
          topRemainingHabitTitle,
        },
        tasks: {
          totalOpenCount,
          dueTodayCount,
          overdueCount,
          completedTodayCount,
          topTaskTitle,
        },
        operationRuns: {
          staleInProgress,
        },
        circle: {
          openReviewFriendName,
          openReviewCount,
          pendingInviteCount,
          pendingInviteSource,
        },
        projects: {
          totalActiveCount: userProjectMemberships.length,
          sharedActive,
        },
        notes: {
          totalCount: userNotes.length,
          sparkNote: sparkCandidate
            ? { noteId: sparkCandidate.id, title: sparkCandidate.title }
            : null,
        },
        activity14d: {
          habits: habitsActivity14d,
          tasks: tasksActivity14d,
          notes: notesActivity14d,
          projects: projectsActivity14d,
          operations: recentOpActivityRows[0]?.total ?? 0,
        },
        explicitEveningCheckinTime:
          habitSettingsRows[0]?.eveningCheckinTime ?? null,
      },
      history,
      hasNudgeForToday,
    };
  }

  async claimDailyNudgeSlot(
    input: ClaimDailyNudgeInput
  ): Promise<SystemNudgeLogRecord | null> {
    const [claimed] = await withDbRetry(() =>
      this.database
        .insert(systemNudgeLogs)
        .values({
          userId: input.userId,
          localDateKey: input.localDateKey,
          category: input.category,
          templateKey: input.templateKey,
          deepLink: input.deepLink,
          deliveryStatus: "claimed",
          sentAt: input.sentAt,
          clickedAt: null,
        })
        .onConflictDoNothing({
          target: [systemNudgeLogs.userId, systemNudgeLogs.localDateKey],
        })
        .returning()
    );
    return claimed ?? null;
  }

  async finalizeDeliveredNudge(
    userId: string,
    logId: string,
    backoff: NudgeBackoffState,
    nowMs: number
  ): Promise<void> {
    await withDbRetry(() =>
      this.database.transaction(async (tx) => {
        await tx
          .update(systemNudgeLogs)
          .set({ deliveryStatus: "delivered" })
          .where(
            and(
              eq(systemNudgeLogs.id, logId),
              eq(systemNudgeLogs.userId, userId)
            )
          );

        await tx
          .insert(userNudgePreferences)
          .values({
            userId,
            enabled: true,
            preferredLocalHour: null,
            tone: "balanced",
            privacyMode: false,
            ignoredStreak: backoff.ignoredStreak,
            nextEligibleAt: backoff.nextEligibleAt,
            autoPausedAt: backoff.autoPausedAt,
            updatedAt: nowMs,
          })
          .onConflictDoUpdate({
            target: userNudgePreferences.userId,
            set: {
              ignoredStreak: backoff.ignoredStreak,
              nextEligibleAt: backoff.nextEligibleAt,
              autoPausedAt: backoff.autoPausedAt,
              updatedAt: nowMs,
            },
          });
      })
    );
  }

  async markNudgeFailedExpired(userId: string, logId: string): Promise<void> {
    await withDbRetry(() =>
      this.database
        .update(systemNudgeLogs)
        .set({ deliveryStatus: "failed_expired" })
        .where(
          and(
            eq(systemNudgeLogs.id, logId),
            eq(systemNudgeLogs.userId, userId)
          )
        )
    );
  }

  async releaseTransientClaim(userId: string, logId: string): Promise<void> {
    await withDbRetry(() =>
      this.database
        .delete(systemNudgeLogs)
        .where(
          and(
            eq(systemNudgeLogs.id, logId),
            eq(systemNudgeLogs.userId, userId),
            eq(systemNudgeLogs.deliveryStatus, "claimed")
          )
        )
    );
  }

  async listRecentClaimedDateKeysByUsers(
    userIds: readonly string[],
    sinceMs: number
  ): Promise<Map<string, Set<string>>> {
    const out = new Map<string, Set<string>>();
    if (userIds.length === 0) return out;
    const uniqueIds = Array.from(new Set(userIds));
    const rows = await this.database
      .select({
        userId: systemNudgeLogs.userId,
        localDateKey: systemNudgeLogs.localDateKey,
      })
      .from(systemNudgeLogs)
      .where(
        and(
          inArray(systemNudgeLogs.userId, uniqueIds),
          gte(systemNudgeLogs.sentAt, sinceMs)
        )
      );
    for (const row of rows) {
      let set = out.get(row.userId);
      if (!set) {
        set = new Set<string>();
        out.set(row.userId, set);
      }
      set.add(row.localDateKey);
    }
    return out;
  }

  async getReminderPipelineCounts(
    nowMs = Date.now()
  ): Promise<ReminderPipelineCounts> {
    const overdueCutoffMs = nowMs - 2 * 60 * 1000;
    const [upcomingRows, overdueRows, undispatchedRows, pushRows] =
      await Promise.all([
        this.database
          .select({ total: count() })
          .from(reminders)
          .where(
            and(
              inArray(reminders.status, ["scheduled", "pending_far", "snoozed"]),
              gt(reminders.remindAt, overdueCutoffMs)
            )
          ),
        this.database
          .select({ total: count() })
          .from(reminders)
          .where(
            and(
              eq(reminders.status, "scheduled"),
              lte(reminders.remindAt, overdueCutoffMs)
            )
          ),
        this.database
          .select({ total: count() })
          .from(reminders)
          .where(
            and(
              eq(reminders.status, "scheduled"),
              isNull(reminders.dispatchedAt)
            )
          ),
        this.database.select({ total: count() }).from(pushSubscriptions),
      ]);

    return {
      scheduledUpcomingCount: Number(upcomingRows[0]?.total ?? 0),
      overdueScheduledCount: Number(overdueRows[0]?.total ?? 0),
      undispatchedCount: Number(undispatchedRows[0]?.total ?? 0),
      activePushSubscriptionsCount: Number(pushRows[0]?.total ?? 0),
    };
  }

  async markNudgeOpened(
    userId: string,
    nudgeId: string,
    nowMs = Date.now()
  ): Promise<MarkNudgeOpenedResult> {
    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const [stamped] = await tx
          .update(systemNudgeLogs)
          .set({ clickedAt: nowMs })
          .where(
            and(
              eq(systemNudgeLogs.id, nudgeId),
              eq(systemNudgeLogs.userId, userId),
              isNull(systemNudgeLogs.clickedAt)
            )
          )
          .returning({ id: systemNudgeLogs.id });

        let owned = Boolean(stamped);
        if (!owned) {
          const [existing] = await tx
            .select({ id: systemNudgeLogs.id })
            .from(systemNudgeLogs)
            .where(
              and(
                eq(systemNudgeLogs.id, nudgeId),
                eq(systemNudgeLogs.userId, userId)
              )
            )
            .limit(1);
          owned = Boolean(existing);
        }

        if (!owned) {
          return { owned: false, attributed: false };
        }

        // Reset fatigue backoff without touching manual `enabled`
        await tx
          .update(userNudgePreferences)
          .set({
            ignoredStreak: 0,
            nextEligibleAt: null,
            autoPausedAt: null,
            updatedAt: nowMs,
          })
          .where(eq(userNudgePreferences.userId, userId));

        return { owned: true, attributed: Boolean(stamped) };
      })
    );
  }

  async getAdminNudgeAnalytics(
    days: 7 | 30,
    nowMs = Date.now()
  ): Promise<AdminNudgeAnalyticsDto> {
    const todayUtcKey = getLocalDateKey(nowMs, "UTC");
    const startUtcDateKey = addDaysToDateKey(todayUtcKey, -(days - 1));
    const windowStartMs = Date.parse(`${startUtcDateKey}T00:00:00.000Z`);

    const [
      pushUsersRows,
      optedInRows,
      autoPausedRows,
      periodLogs,
    ] = await Promise.all([
      this.database
        .select({
          total: sql<number>`COUNT(DISTINCT ${pushSubscriptions.userId})`,
        })
        .from(pushSubscriptions)
        .innerJoin(users, eq(users.id, pushSubscriptions.userId))
        .where(eq(users.isSuspended, false)),
      this.database
        .select({
          total: sql<number>`COUNT(DISTINCT ${pushSubscriptions.userId})`,
        })
        .from(pushSubscriptions)
        .innerJoin(users, eq(users.id, pushSubscriptions.userId))
        .leftJoin(
          userNudgePreferences,
          eq(userNudgePreferences.userId, pushSubscriptions.userId)
        )
        .where(
          and(
            eq(users.isSuspended, false),
            sql`COALESCE(${userNudgePreferences.enabled}, 1) = 1`
          )
        ),
      this.database
        .select({ total: count() })
        .from(userNudgePreferences)
        .where(isNotNull(userNudgePreferences.autoPausedAt)),
      this.database
        .select({
          category: systemNudgeLogs.category,
          deliveryStatus: systemNudgeLogs.deliveryStatus,
          sentAt: systemNudgeLogs.sentAt,
          clickedAt: systemNudgeLogs.clickedAt,
        })
        .from(systemNudgeLogs)
        .where(gte(systemNudgeLogs.sentAt, windowStartMs)),
    ]);

    const dailyMap = new Map<string, AdminNudgeDailyPoint>();
    for (let offset = 0; offset < days; offset++) {
      const dateKey = addDaysToDateKey(startUtcDateKey, offset);
      dailyMap.set(dateKey, {
        dateKey,
        delivered: 0,
        clicked: 0,
        failedExpired: 0,
      });
    }

    const categoryMap = new Map<
      SystemNudgeCategory,
      { delivered: number; clicked: number; lastSentAt: number | null }
    >();
    for (const cat of SYSTEM_NUDGE_CATEGORIES) {
      categoryMap.set(cat, { delivered: 0, clicked: 0, lastSentAt: null });
    }

    let deliveredCount = 0;
    let clickedCount = 0;

    for (const log of periodLogs) {
      const dayKey = getLocalDateKey(log.sentAt, "UTC");
      const dayBucket = dailyMap.get(dayKey);
      const catBucket = categoryMap.get(log.category);

      if (log.deliveryStatus === "delivered") {
        deliveredCount += 1;
        if (dayBucket) dayBucket.delivered += 1;
        if (catBucket) {
          catBucket.delivered += 1;
          if (catBucket.lastSentAt === null || log.sentAt > catBucket.lastSentAt) {
            catBucket.lastSentAt = log.sentAt;
          }
        }
        if (log.clickedAt !== null) {
          clickedCount += 1;
          if (dayBucket) dayBucket.clicked += 1;
          if (catBucket) catBucket.clicked += 1;
        }
      } else if (log.deliveryStatus === "failed_expired") {
        if (dayBucket) dayBucket.failedExpired += 1;
      }
    }

    const ctrPercent =
      deliveredCount > 0
        ? Number(((clickedCount / deliveredCount) * 100).toFixed(1))
        : 0;

    const categoryPerformance: AdminNudgeCategoryRow[] = SYSTEM_NUDGE_CATEGORIES.map(
      (category) => {
        const stats = categoryMap.get(category)!;
        return {
          category,
          delivered: stats.delivered,
          clicked: stats.clicked,
          ctrPercent:
            stats.delivered > 0
              ? Number(((stats.clicked / stats.delivered) * 100).toFixed(1))
              : 0,
          lastSentAt: stats.lastSentAt,
        };
      }
    ).sort((a, b) => {
      if (b.delivered !== a.delivered) return b.delivered - a.delivered;
      return b.ctrPercent - a.ctrPercent;
    });

    return {
      periodDays: days,
      generatedAtMs: nowMs,
      kpis: {
        pushEnabledUsers: Number(pushUsersRows[0]?.total ?? 0),
        optedInUsers: Number(optedInRows[0]?.total ?? 0),
        deliveredCount,
        clickedCount,
        ctrPercent,
        autoPausedUsers: Number(autoPausedRows[0]?.total ?? 0),
      },
      dailySeries: Array.from(dailyMap.values()),
      categoryPerformance,
    };
  }
}

export const nudgeRepository: NudgeRepository = new DrizzleNudgeRepository();
