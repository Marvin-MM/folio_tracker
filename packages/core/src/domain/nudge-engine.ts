import type {
  NudgeSuppressionReason,
  NudgeTone,
  SystemNudgeCategory,
  SystemNudgeDeliveryStatus,
} from "@repo/contracts";
import { addDaysToDateKey, getLocalDateKey } from "./habit-analytics";

export const NUDGE_QUIET_START_HOUR = 22;
export const NUDGE_QUIET_END_HOUR = 7;
export const NUDGE_ACTIVE_SUPPRESSION_MS = 3 * 60 * 60 * 1000;
export const NUDGE_TEMPLATE_LOOKBACK_DAYS = 14;
export const NUDGE_CELEBRATION_COOLDOWN_DAYS = 7;
export const NUDGE_TITLE_MAX_LEN = 48;
export const NUDGE_BODY_MAX_LEN = 120;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export interface NudgePreferenceSnapshot {
  enabled: boolean;
  preferredLocalHour: number | null;
  tone: NudgeTone;
  privacyMode: boolean;
  ignoredStreak: number;
  nextEligibleAt: number | null;
  autoPausedAt: number | null;
}

export interface NudgeHistoryEntry {
  localDateKey: string;
  category: SystemNudgeCategory;
  templateKey: string;
  deliveryStatus: SystemNudgeDeliveryStatus;
  sentAt: number;
  clickedAt: number | null;
}

export interface NudgeWorkspaceSnapshot {
  habits: {
    totalActiveCount: number;
    scheduledTodayCount: number;
    doneTodayCount: number;
    remainingTodayCount: number;
    topStreakAtRisk: {
      title: string;
      streakDays: number;
    } | null;
    topRemainingHabitTitle: string | null;
  };
  tasks: {
    totalOpenCount: number;
    dueTodayCount: number;
    overdueCount: number;
    completedTodayCount: number;
    topTaskTitle: string | null;
  };
  operationRuns: {
    staleInProgress: {
      runId: string;
      operationTitle: string;
      completedSteps: number;
      totalSteps: number;
      untouchedDays: number;
    } | null;
  };
  circle: {
    openReviewFriendName: string | null;
    openReviewCount: number;
    pendingInviteCount: number;
    pendingInviteSource: "circle" | "inbox";
  };
  projects: {
    totalActiveCount: number;
    sharedActive: {
      projectId: string;
      projectName: string;
      openCount: number;
      hasTeammateActivity: boolean;
    } | null;
  };
  notes: {
    totalCount: number;
    sparkNote: {
      noteId: string;
      title: string;
    } | null;
  };
  activity14d: {
    habits: number;
    tasks: number;
    notes: number;
    projects: number;
    operations: number;
  };
  explicitEveningCheckinTime: string | null;
}

export interface NudgeEligibilityInput {
  nowMs: number;
  timezone: string;
  hasActivePushSubscription: boolean;
  prefs: NudgePreferenceSnapshot;
  hasActiveHabits: boolean;
  scheduledHabitsTodayCount: number;
  explicitEveningCheckinTime: string | null;
  hasNudgeForToday: boolean;
  lastActiveAt: number | null;
}

export type NudgeEligibilityResult =
  | {
      eligible: true;
      localDateKey: string;
      localHour: number;
      targetLocalHour: number;
    }
  | {
      eligible: false;
      reason: Exclude<NudgeSuppressionReason, "no_candidate">;
      localDateKey: string;
      localHour: number;
      targetLocalHour: number;
    };

export interface NudgeCandidate {
  category: SystemNudgeCategory;
  deepLink: string;
  baseUrgency: number;
  momentumBonus: number;
  context: {
    habitTitle?: string;
    streakDays?: number;
    doneCount?: number;
    remainingCount?: number;
    topHabit?: string;
    dueCount?: number;
    overdueCount?: number;
    topTaskTitle?: string;
    operationTitle?: string;
    completedSteps?: number;
    totalSteps?: number;
    friendName?: string;
    pendingCount?: number;
    projectName?: string;
    openCount?: number;
    noteTitle?: string;
    suggestedModule?: "habits" | "operations";
  };
}

export interface ScoredNudgeCandidate extends NudgeCandidate {
  affinityMultiplier: number;
  recentCategoryPenalty: number;
  score: number;
}

export interface RenderedNudgeMessage {
  category: SystemNudgeCategory;
  templateKey: string;
  title: string;
  body: string;
  deepLink: string;
  privacyMode: boolean;
  tone: NudgeTone;
}

export interface NudgeBackoffState {
  ignoredStreak: number;
  nextEligibleAt: number | null;
  autoPausedAt: number | null;
}

interface NudgeTemplateDef {
  key: string;
  category: SystemNudgeCategory;
  tone: NudgeTone;
  privacySafe: boolean;
  deepLinkOverride?: string;
  render: (ctx: NudgeCandidate["context"]) => { title: string; body: string };
}

const CATEGORY_TIE_BREAK_ORDER: readonly SystemNudgeCategory[] = [
  "habit_streak_save",
  "task_focus",
  "habit_momentum",
  "circle_social",
  "operation_resume",
  "project_collab",
  "all_done_celebration",
  "cold_start",
  "note_spark",
  "feature_discovery",
];

function normalizeTimezone(timezone: string): string {
  const trimmed = timezone.trim();
  if (!trimmed) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return trimmed;
  } catch {
    return "UTC";
  }
}

export function getLocalHour(nowMs: number, timezone: string): number {
  const tz = normalizeTimezone(timezone);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(nowMs));
  const hourRaw = parts.find((p) => p.type === "hour")?.value ?? "0";
  const parsed = Number.parseInt(hourRaw, 10);
  return Number.isFinite(parsed) ? parsed % 24 : 0;
}

export function resolveSmartDefaultHour(hasActiveHabits: boolean): number {
  return hasActiveHabits ? 18 : 9;
}

export function resolveTargetLocalHour(
  preferredLocalHour: number | null,
  hasActiveHabits: boolean
): number {
  if (
    preferredLocalHour !== null &&
    Number.isInteger(preferredLocalHour) &&
    preferredLocalHour >= 7 &&
    preferredLocalHour <= 21
  ) {
    return preferredLocalHour;
  }
  return resolveSmartDefaultHour(hasActiveHabits);
}

/**
 * Stage 1: Strict eligibility, quiet hours, active-user, fatigue, and
 * explicit evening habit check-in anti-overlap evaluator.
 */
export function evaluateNudgeEligibility(
  input: NudgeEligibilityInput
): NudgeEligibilityResult {
  const tz = normalizeTimezone(input.timezone);
  const localDateKey = getLocalDateKey(input.nowMs, tz);
  const localHour = getLocalHour(input.nowMs, tz);
  const targetLocalHour = resolveTargetLocalHour(
    input.prefs.preferredLocalHour,
    input.hasActiveHabits
  );

  const reject = (
    reason: Exclude<NudgeSuppressionReason, "no_candidate">
  ): NudgeEligibilityResult => ({
    eligible: false,
    reason,
    localDateKey,
    localHour,
    targetLocalHour,
  });

  if (!input.hasActivePushSubscription) {
    return reject("no_push_subscription");
  }
  if (!input.prefs.enabled) {
    return reject("manually_disabled");
  }
  if (input.prefs.autoPausedAt !== null) {
    return reject("fatigue_auto_paused");
  }
  if (localHour < NUDGE_QUIET_END_HOUR || localHour >= NUDGE_QUIET_START_HOUR) {
    return reject("quiet_hours");
  }
  if (localHour !== targetLocalHour) {
    return reject("hour_mismatch");
  }
  if (input.hasNudgeForToday) {
    return reject("already_sent_today");
  }
  if (
    input.lastActiveAt !== null &&
    input.nowMs - input.lastActiveAt < NUDGE_ACTIVE_SUPPRESSION_MS
  ) {
    return reject("recently_active");
  }
  if (
    input.prefs.nextEligibleAt !== null &&
    input.nowMs < input.prefs.nextEligibleAt
  ) {
    return reject("fatigue_backoff_active");
  }
  if (
    input.explicitEveningCheckinTime !== null &&
    input.explicitEveningCheckinTime.trim().length > 0 &&
    input.scheduledHabitsTodayCount > 0
  ) {
    return reject("explicit_evening_checkin_overlap");
  }

  return {
    eligible: true,
    localDateKey,
    localHour,
    targetLocalHour,
  };
}

function dateKeyDiffDays(newerKey: string, olderKey: string): number {
  const [ny, nm, nd] = newerKey.split("-").map(Number);
  const [oy, om, od] = olderKey.split("-").map(Number);
  if (!ny || !nm || !nd || !oy || !om || !od) return Number.POSITIVE_INFINITY;
  const newerUtc = Date.UTC(ny, nm - 1, nd);
  const olderUtc = Date.UTC(oy, om - 1, od);
  return Math.round((newerUtc - olderUtc) / DAY_MS);
}

function wasCategorySentWithinDays(
  history: readonly NudgeHistoryEntry[],
  category: SystemNudgeCategory,
  localDateKey: string,
  days: number
): boolean {
  for (const entry of history) {
    if (entry.category !== category) continue;
    if (entry.deliveryStatus === "failed_expired") continue;
    const diff = dateKeyDiffDays(localDateKey, entry.localDateKey);
    if (diff >= 0 && diff < days) {
      return true;
    }
  }
  return false;
}

/**
 * Stage 2: Inspect the user's real multi-module workspace snapshot and emit
 * grounded candidate nudges across all 10 categories.
 */
export function generateNudgeCandidates(
  snapshot: NudgeWorkspaceSnapshot,
  history: readonly NudgeHistoryEntry[],
  localDateKey: string
): NudgeCandidate[] {
  const isEmptyWorkspace =
    snapshot.habits.totalActiveCount === 0 &&
    snapshot.tasks.totalOpenCount === 0 &&
    snapshot.tasks.completedTodayCount === 0 &&
    snapshot.projects.totalActiveCount === 0 &&
    snapshot.notes.totalCount === 0 &&
    snapshot.operationRuns.staleInProgress === null;

  if (isEmptyWorkspace) {
    return [
      {
        category: "cold_start",
        deepLink: "/app/habits",
        baseUrgency: 58,
        momentumBonus: 0,
        context: {},
      },
    ];
  }

  const hasTodayItems =
    snapshot.habits.scheduledTodayCount > 0 ||
    snapshot.tasks.dueTodayCount > 0 ||
    snapshot.tasks.overdueCount > 0 ||
    snapshot.tasks.completedTodayCount > 0;
  const allTodayComplete =
    hasTodayItems &&
    snapshot.habits.remainingTodayCount === 0 &&
    snapshot.tasks.dueTodayCount === 0 &&
    snapshot.tasks.overdueCount === 0 &&
    snapshot.habits.doneTodayCount + snapshot.tasks.completedTodayCount > 0;

  if (allTodayComplete) {
    if (
      wasCategorySentWithinDays(
        history,
        "all_done_celebration",
        localDateKey,
        NUDGE_CELEBRATION_COOLDOWN_DAYS
      )
    ) {
      return [];
    }
    return [
      {
        category: "all_done_celebration",
        deepLink: "/app/today",
        baseUrgency: 62,
        momentumBonus: 8,
        context: {
          doneCount:
            snapshot.habits.doneTodayCount + snapshot.tasks.completedTodayCount,
        },
      },
    ];
  }

  const candidates: NudgeCandidate[] = [];

  if (
    snapshot.habits.topStreakAtRisk &&
    snapshot.habits.topStreakAtRisk.streakDays >= 3
  ) {
    const streakDays = snapshot.habits.topStreakAtRisk.streakDays;
    candidates.push({
      category: "habit_streak_save",
      deepLink: "/app/habits",
      baseUrgency: streakDays >= 14 ? 94 : streakDays >= 7 ? 90 : 86,
      momentumBonus: Math.min(12, Math.floor(streakDays / 3) * 2),
      context: {
        habitTitle: snapshot.habits.topStreakAtRisk.title,
        streakDays,
      },
    });
  }

  if (
    snapshot.habits.scheduledTodayCount > 0 &&
    snapshot.habits.remainingTodayCount >= 1
  ) {
    const partialProgress =
      snapshot.habits.doneTodayCount > 0 &&
      snapshot.habits.remainingTodayCount > 0;
    candidates.push({
      category: "habit_momentum",
      deepLink: "/app/today",
      baseUrgency: 75,
      momentumBonus: partialProgress ? 10 : 2,
      context: {
        doneCount: snapshot.habits.doneTodayCount,
        remainingCount: snapshot.habits.remainingTodayCount,
        topHabit: snapshot.habits.topRemainingHabitTitle ?? undefined,
      },
    });
  }

  if (snapshot.tasks.dueTodayCount > 0 || snapshot.tasks.overdueCount > 0) {
    candidates.push({
      category: "task_focus",
      deepLink: "/app/today",
      baseUrgency: snapshot.tasks.overdueCount > 0 ? 82 : 76,
      momentumBonus:
        snapshot.tasks.overdueCount > 0
          ? 8
          : snapshot.tasks.completedTodayCount > 0
            ? 5
            : 0,
      context: {
        dueCount: snapshot.tasks.dueTodayCount,
        overdueCount: snapshot.tasks.overdueCount,
        topTaskTitle: snapshot.tasks.topTaskTitle ?? undefined,
      },
    });
  }

  if (
    snapshot.operationRuns.staleInProgress &&
    snapshot.operationRuns.staleInProgress.untouchedDays >= 1 &&
    snapshot.operationRuns.staleInProgress.untouchedDays <= 7
  ) {
    const run = snapshot.operationRuns.staleInProgress;
    candidates.push({
      category: "operation_resume",
      deepLink: `/app/operations/runs/${run.runId}`,
      baseUrgency: 68,
      momentumBonus: run.completedSteps > 0 ? 7 : 0,
      context: {
        operationTitle: run.operationTitle,
        completedSteps: run.completedSteps,
        totalSteps: run.totalSteps,
      },
    });
  }

  if (
    snapshot.circle.openReviewCount > 0 ||
    snapshot.circle.pendingInviteCount > 0
  ) {
    const useCircleRoute =
      snapshot.circle.openReviewCount > 0 ||
      snapshot.circle.pendingInviteSource === "circle";
    candidates.push({
      category: "circle_social",
      deepLink: useCircleRoute ? "/app/habits/circle" : "/app/inbox",
      baseUrgency: 72,
      momentumBonus: snapshot.circle.openReviewCount > 0 ? 6 : 3,
      context: {
        friendName: snapshot.circle.openReviewFriendName ?? undefined,
        pendingCount:
          snapshot.circle.openReviewCount + snapshot.circle.pendingInviteCount,
      },
    });
  }

  if (
    snapshot.projects.sharedActive &&
    (snapshot.projects.sharedActive.openCount > 0 ||
      snapshot.projects.sharedActive.hasTeammateActivity)
  ) {
    const shared = snapshot.projects.sharedActive;
    candidates.push({
      category: "project_collab",
      deepLink: `/app/projects/${shared.projectId}`,
      baseUrgency: 65,
      momentumBonus: shared.hasTeammateActivity ? 6 : 2,
      context: {
        projectName: shared.projectName,
        openCount: shared.openCount,
      },
    });
  }

  if (snapshot.notes.sparkNote && snapshot.activity14d.notes > 0) {
    candidates.push({
      category: "note_spark",
      deepLink: `/app/notes?item=${snapshot.notes.sparkNote.noteId}`,
      baseUrgency: 54,
      momentumBonus: snapshot.activity14d.notes >= 3 ? 4 : 0,
      context: {
        noteTitle: snapshot.notes.sparkNote.title,
      },
    });
  }

  const activeModuleEntries = Object.entries(snapshot.activity14d).filter(
    ([, count]) => count > 0
  );
  if (activeModuleEntries.length === 1) {
    const activeModule = activeModuleEntries[0]?.[0];
    const suggestHabits =
      activeModule !== "habits" && snapshot.habits.totalActiveCount === 0;
    const suggestedModule: "habits" | "operations" = suggestHabits
      ? "habits"
      : "operations";
    candidates.push({
      category: "feature_discovery",
      deepLink: suggestedModule === "habits" ? "/app/habits" : "/app/operations",
      baseUrgency: 44,
      momentumBonus: 0,
      context: {
        suggestedModule,
      },
    });
  }

  return candidates;
}

function getModuleActivityForCategory(
  category: SystemNudgeCategory,
  activity: NudgeWorkspaceSnapshot["activity14d"]
): number {
  switch (category) {
    case "habit_streak_save":
    case "habit_momentum":
    case "circle_social":
      return activity.habits;
    case "task_focus":
      return activity.tasks;
    case "operation_resume":
      return activity.operations;
    case "project_collab":
      return activity.projects;
    case "note_spark":
      return activity.notes;
    case "all_done_celebration":
      return activity.habits + activity.tasks;
    case "feature_discovery":
    case "cold_start":
      return 0;
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function computeAffinityMultiplier(
  category: SystemNudgeCategory,
  snapshot: NudgeWorkspaceSnapshot,
  history: readonly NudgeHistoryEntry[]
): number {
  let multiplier = 1.0;

  const totalActivity =
    snapshot.activity14d.habits +
    snapshot.activity14d.tasks +
    snapshot.activity14d.notes +
    snapshot.activity14d.projects +
    snapshot.activity14d.operations;
  const moduleActivity = getModuleActivityForCategory(
    category,
    snapshot.activity14d
  );

  if (totalActivity > 0 && moduleActivity > 0) {
    const share = moduleActivity / totalActivity;
    multiplier += 0.1 + Math.min(0.18, share * 0.25);
  }

  let clicks = 0;
  let ignores = 0;
  for (const log of history) {
    if (log.category !== category) continue;
    if (log.deliveryStatus !== "delivered") continue;
    if (log.clickedAt !== null) clicks += 1;
    else ignores += 1;
  }

  multiplier += clicks * 0.14;
  multiplier -= ignores * 0.08;

  return Number(clamp(multiplier, 0.7, 1.5).toFixed(3));
}

function computeRecentCategoryPenalty(
  category: SystemNudgeCategory,
  history: readonly NudgeHistoryEntry[],
  localDateKey: string
): number {
  const yesterday = addDaysToDateKey(localDateKey, -1);
  const twoDaysAgo = addDaysToDateKey(localDateKey, -2);

  let penalty = 0;
  for (const log of history) {
    if (log.category !== category) continue;
    if (log.deliveryStatus === "failed_expired") continue;
    if (log.localDateKey === yesterday) {
      penalty = Math.max(penalty, 35);
    } else if (log.localDateKey === twoDaysAgo) {
      penalty = Math.max(penalty, 15);
    }
  }
  return penalty;
}

/**
 * Stage 3: Weighted priority scoring combining urgency, module/CTR affinity,
 * momentum, and recent category anti-repetition penalty.
 */
export function scoreCandidates(
  candidates: readonly NudgeCandidate[],
  snapshot: NudgeWorkspaceSnapshot,
  history: readonly NudgeHistoryEntry[],
  localDateKey: string
): ScoredNudgeCandidate[] {
  return candidates
    .map((candidate) => {
      const affinityMultiplier = computeAffinityMultiplier(
        candidate.category,
        snapshot,
        history
      );
      const recentCategoryPenalty = computeRecentCategoryPenalty(
        candidate.category,
        history,
        localDateKey
      );
      const score = Number(
        (
          candidate.baseUrgency * affinityMultiplier +
          candidate.momentumBonus -
          recentCategoryPenalty
        ).toFixed(2)
      );
      return {
        ...candidate,
        affinityMultiplier,
        recentCategoryPenalty,
        score,
      };
    })
    .sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.baseUrgency !== a.baseUrgency) return b.baseUrgency - a.baseUrgency;
      return (
        CATEGORY_TIE_BREAK_ORDER.indexOf(a.category) -
        CATEGORY_TIE_BREAK_ORDER.indexOf(b.category)
      );
    });
}

function cleanLabel(raw: string | undefined, fallback: string, maxLen = 30): string {
  const normalized = (raw ?? "").replace(/\s+/g, " ").trim();
  if (!normalized) return fallback;
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function clampCopy(raw: string, maxLen: number): string {
  const normalized = raw.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) return normalized;
  const sliced = normalized.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxLen * 0.6) ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.trimEnd()}…`;
}

export const NUDGE_TEMPLATE_CATALOG: readonly NudgeTemplateDef[] = [
  // 1. habit_streak_save (6 standard + 2 privacy)
  {
    key: "habit_streak_save_bal_1",
    category: "habit_streak_save",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: `Protect your ${c.streakDays ?? 3}-day streak`,
      body: `"${cleanLabel(c.habitTitle, "Your habit")}" is still open today. One quick check-in keeps it alive.`,
    }),
  },
  {
    key: "habit_streak_save_bal_2",
    category: "habit_streak_save",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: `${c.streakDays ?? 3} days strong — keep rolling`,
      body: `Don't let "${cleanLabel(c.habitTitle, "your habit")}" slip tonight. Log it in two taps.`,
    }),
  },
  {
    key: "habit_streak_save_bal_3",
    category: "habit_streak_save",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: "Streak rescue check-in",
      body: `"${cleanLabel(c.habitTitle, "Your habit")}" is sitting at ${c.streakDays ?? 3} days. Lock in today's win.`,
    }),
  },
  {
    key: "habit_streak_save_min_1",
    category: "habit_streak_save",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: `${cleanLabel(c.habitTitle, "Habit", 26)} · ${c.streakDays ?? 3}d`,
      body: `Scheduled today. Log check-in to continue your ${c.streakDays ?? 3}-day streak.`,
    }),
  },
  {
    key: "habit_streak_save_min_2",
    category: "habit_streak_save",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: `Habit streak: ${c.streakDays ?? 3} days`,
      body: `"${cleanLabel(c.habitTitle, "Scheduled habit")}" remains unlogged today.`,
    }),
  },
  {
    key: "habit_streak_save_min_3",
    category: "habit_streak_save",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: "Unlogged streak habit",
      body: `Log "${cleanLabel(c.habitTitle, "your habit")}" (${c.streakDays ?? 3}d) before day's end.`,
    }),
  },
  {
    key: "habit_streak_save_priv_bal_1",
    category: "habit_streak_save",
    tone: "balanced",
    privacySafe: true,
    render: (c) => ({
      title: `Keep your ${c.streakDays ?? 3}-day streak going`,
      body: "You have a scheduled habit waiting for today's check-in in Folio.",
    }),
  },
  {
    key: "habit_streak_save_priv_min_1",
    category: "habit_streak_save",
    tone: "minimal",
    privacySafe: true,
    render: (c) => ({
      title: `Streak check-in (${c.streakDays ?? 3}d)`,
      body: "One scheduled habit is waiting to be logged today.",
    }),
  },

  // 2. habit_momentum (6 standard + 2 privacy)
  {
    key: "habit_momentum_bal_1",
    category: "habit_momentum",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title:
        (c.doneCount ?? 0) > 0
          ? `${c.doneCount} down, ${c.remainingCount ?? 1} to go`
          : "Quick habit check-in",
      body: c.topHabit
        ? `Up next: "${cleanLabel(c.topHabit, "today's habit")}". A quick tap builds real momentum.`
        : `You have ${c.remainingCount ?? 1} scheduled habit${(c.remainingCount ?? 1) === 1 ? "" : "s"} left today.`,
    }),
  },
  {
    key: "habit_momentum_bal_2",
    category: "habit_momentum",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: "Keep today's rhythm moving",
      body: `${c.remainingCount ?? 1} habit${(c.remainingCount ?? 1) === 1 ? "" : "s"} still open, starting with "${cleanLabel(c.topHabit, "your next habit")}".`,
    }),
  },
  {
    key: "habit_momentum_bal_3",
    category: "habit_momentum",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: "Finish strong today",
      body:
        (c.doneCount ?? 0) > 0
          ? `Already logged ${c.doneCount} today. "${cleanLabel(c.topHabit, "Next habit")}" is ready when you are.`
          : `Start small with "${cleanLabel(c.topHabit, "your first habit")}" and build from there.`,
    }),
  },
  {
    key: "habit_momentum_min_1",
    category: "habit_momentum",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: `${c.remainingCount ?? 1} habit${(c.remainingCount ?? 1) === 1 ? "" : "s"} remaining`,
      body: c.topHabit
        ? `Done: ${c.doneCount ?? 0}. Next: "${cleanLabel(c.topHabit, "Habit")}".`
        : `${c.doneCount ?? 0} logged today, ${c.remainingCount ?? 1} remaining.`,
    }),
  },
  {
    key: "habit_momentum_min_2",
    category: "habit_momentum",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: "Daily habits status",
      body: `${c.doneCount ?? 0} completed, ${c.remainingCount ?? 1} open. Next: "${cleanLabel(c.topHabit, "Scheduled habit")}".`,
    }),
  },
  {
    key: "habit_momentum_min_3",
    category: "habit_momentum",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: "Today's habit queue",
      body: `"${cleanLabel(c.topHabit, "Habit")}" and ${Math.max(0, (c.remainingCount ?? 1) - 1)} more left to log.`,
    }),
  },
  {
    key: "habit_momentum_priv_bal_1",
    category: "habit_momentum",
    tone: "balanced",
    privacySafe: true,
    render: (c) => ({
      title: `${c.remainingCount ?? 1} habit${(c.remainingCount ?? 1) === 1 ? "" : "s"} left today`,
      body: "Open Folio whenever you're ready for a quick daily check-in.",
    }),
  },
  {
    key: "habit_momentum_priv_min_1",
    category: "habit_momentum",
    tone: "minimal",
    privacySafe: true,
    render: (c) => ({
      title: "Daily check-in",
      body: `${c.doneCount ?? 0} logged, ${c.remainingCount ?? 1} remaining today.`,
    }),
  },

  // 3. task_focus (6 standard + 2 privacy)
  {
    key: "task_focus_bal_1",
    category: "task_focus",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title:
        (c.overdueCount ?? 0) > 0
          ? "Clear one priority task"
          : "Today's focus is lined up",
      body: `"${cleanLabel(c.topTaskTitle, "Your top task")}" is waiting — knocking out one item changes the whole day.`,
    }),
  },
  {
    key: "task_focus_bal_2",
    category: "task_focus",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: `${(c.dueCount ?? 0) + (c.overdueCount ?? 0)} task${(c.dueCount ?? 0) + (c.overdueCount ?? 0) === 1 ? "" : "s"} on your desk`,
      body: `Start with "${cleanLabel(c.topTaskTitle, "your next task")}" and check it off in Today.`,
    }),
  },
  {
    key: "task_focus_bal_3",
    category: "task_focus",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: "Quick focus window",
      body:
        (c.overdueCount ?? 0) > 0
          ? `${c.overdueCount} overdue item${c.overdueCount === 1 ? "" : "s"}, led by "${cleanLabel(c.topTaskTitle, "priority task")}".`
          : `Ready to wrap up "${cleanLabel(c.topTaskTitle, "today's task")}"?`,
    }),
  },
  {
    key: "task_focus_min_1",
    category: "task_focus",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title:
        (c.overdueCount ?? 0) > 0
          ? `${c.overdueCount} overdue · ${c.dueCount ?? 0} due today`
          : `${c.dueCount ?? 1} task${(c.dueCount ?? 1) === 1 ? "" : "s"} due today`,
      body: `Top item: "${cleanLabel(c.topTaskTitle, "Open task")}".`,
    }),
  },
  {
    key: "task_focus_min_2",
    category: "task_focus",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: "Today's task queue",
      body: `"${cleanLabel(c.topTaskTitle, "Scheduled task")}" is open in Today.`,
    }),
  },
  {
    key: "task_focus_min_3",
    category: "task_focus",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: "Open focus items",
      body: `${(c.dueCount ?? 0) + (c.overdueCount ?? 0)} scheduled. Next: "${cleanLabel(c.topTaskTitle, "Task")}".`,
    }),
  },
  {
    key: "task_focus_priv_bal_1",
    category: "task_focus",
    tone: "balanced",
    privacySafe: true,
    render: (c) => ({
      title: "Ready for a quick win?",
      body: `You have ${(c.dueCount ?? 0) + (c.overdueCount ?? 0)} scheduled item${(c.dueCount ?? 0) + (c.overdueCount ?? 0) === 1 ? "" : "s"} lined up in Folio.`,
    }),
  },
  {
    key: "task_focus_priv_min_1",
    category: "task_focus",
    tone: "minimal",
    privacySafe: true,
    render: (c) => ({
      title: "Scheduled tasks",
      body: `${(c.dueCount ?? 0) + (c.overdueCount ?? 0)} open item${(c.dueCount ?? 0) + (c.overdueCount ?? 0) === 1 ? "" : "s"} in Today.`,
    }),
  },

  // 4. operation_resume (6 standard + 2 privacy)
  {
    key: "operation_resume_bal_1",
    category: "operation_resume",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: "Pick up where you left off",
      body: `"${cleanLabel(c.operationTitle, "Your operation")}" is at ${c.completedSteps ?? 0}/${c.totalSteps ?? 1} steps. Ready for the next one?`,
    }),
  },
  {
    key: "operation_resume_bal_2",
    category: "operation_resume",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: "In-progress run waiting",
      body: `Your run of "${cleanLabel(c.operationTitle, "this operation")}" has ${Math.max(1, (c.totalSteps ?? 1) - (c.completedSteps ?? 0))} steps left.`,
    }),
  },
  {
    key: "operation_resume_bal_3",
    category: "operation_resume",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: "Close out your active run",
      body: `"${cleanLabel(c.operationTitle, "Operation run")}" (${c.completedSteps ?? 0}/${c.totalSteps ?? 1}) is paused right where you left it.`,
    }),
  },
  {
    key: "operation_resume_min_1",
    category: "operation_resume",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: `Resume run (${c.completedSteps ?? 0}/${c.totalSteps ?? 1})`,
      body: `"${cleanLabel(c.operationTitle, "Operation")}" is still in progress.`,
    }),
  },
  {
    key: "operation_resume_min_2",
    category: "operation_resume",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: "Active operation run",
      body: `"${cleanLabel(c.operationTitle, "Operation")}" — ${c.completedSteps ?? 0} of ${c.totalSteps ?? 1} steps completed.`,
    }),
  },
  {
    key: "operation_resume_min_3",
    category: "operation_resume",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: "Unfinished checklist run",
      body: `Continue "${cleanLabel(c.operationTitle, "Operation")}" (${c.completedSteps ?? 0}/${c.totalSteps ?? 1}).`,
    }),
  },
  {
    key: "operation_resume_priv_bal_1",
    category: "operation_resume",
    tone: "balanced",
    privacySafe: true,
    render: (c) => ({
      title: "An active run is waiting",
      body: `You're ${c.completedSteps ?? 0}/${c.totalSteps ?? 1} steps through an in-progress run in Folio.`,
    }),
  },
  {
    key: "operation_resume_priv_min_1",
    category: "operation_resume",
    tone: "minimal",
    privacySafe: true,
    render: (c) => ({
      title: "Operation run in progress",
      body: `${c.completedSteps ?? 0}/${c.totalSteps ?? 1} steps completed. Tap to resume.`,
    }),
  },

  // 5. circle_social (6 standard + 2 privacy)
  {
    key: "circle_social_bal_1",
    category: "circle_social",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: c.friendName
        ? `${cleanLabel(c.friendName, "A friend", 22)}'s review is open`
        : "Your Circle has an update",
      body: c.friendName
        ? `Drop a quick check-in note for ${cleanLabel(c.friendName, "your friend", 24)} while the window is open.`
        : `You have ${c.pendingCount ?? 1} pending invite${(c.pendingCount ?? 1) === 1 ? "" : "s"} waiting for a reply.`,
    }),
  },
  {
    key: "circle_social_bal_2",
    category: "circle_social",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: "Accountability check-in",
      body: c.friendName
        ? `${cleanLabel(c.friendName, "Your friend", 24)} has an open Circle review window right now.`
        : `${c.pendingCount ?? 1} invitation${(c.pendingCount ?? 1) === 1 ? "" : "s"} waiting in your workspace.`,
    }),
  },
  {
    key: "circle_social_bal_3",
    category: "circle_social",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: "Someone's waiting in Folio",
      body: c.friendName
        ? `Cheer on ${cleanLabel(c.friendName, "your Circle", 24)} — their review window is open.`
        : `Review ${c.pendingCount ?? 1} pending collaboration invite${(c.pendingCount ?? 1) === 1 ? "" : "s"}.`,
    }),
  },
  {
    key: "circle_social_min_1",
    category: "circle_social",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: c.friendName ? "Circle review window open" : "Pending invitations",
      body: c.friendName
        ? `Review open for ${cleanLabel(c.friendName, "Circle member", 24)}.`
        : `${c.pendingCount ?? 1} pending invite${(c.pendingCount ?? 1) === 1 ? "" : "s"} awaiting response.`,
    }),
  },
  {
    key: "circle_social_min_2",
    category: "circle_social",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: "Circle & invites update",
      body: c.friendName
        ? `${cleanLabel(c.friendName, "Friend", 24)}'s habit review is active (${c.pendingCount ?? 1} total).`
        : `${c.pendingCount ?? 1} pending workspace invite${(c.pendingCount ?? 1) === 1 ? "" : "s"}.`,
    }),
  },
  {
    key: "circle_social_min_3",
    category: "circle_social",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: `${c.pendingCount ?? 1} Circle action${(c.pendingCount ?? 1) === 1 ? "" : "s"}`,
      body: c.friendName
        ? `Open review window with ${cleanLabel(c.friendName, "a friend", 24)}.`
        : "Open Inbox to accept or decline pending invites.",
    }),
  },
  {
    key: "circle_social_priv_bal_1",
    category: "circle_social",
    tone: "balanced",
    privacySafe: true,
    render: (c) => ({
      title: "New Circle activity",
      body: `You have ${c.pendingCount ?? 1} open social update${(c.pendingCount ?? 1) === 1 ? "" : "s"} waiting in Folio.`,
    }),
  },
  {
    key: "circle_social_priv_min_1",
    category: "circle_social",
    tone: "minimal",
    privacySafe: true,
    render: (c) => ({
      title: "Workspace update",
      body: `${c.pendingCount ?? 1} pending Circle or invite item${(c.pendingCount ?? 1) === 1 ? "" : "s"}.`,
    }),
  },

  // 6. project_collab (6 standard + 2 privacy)
  {
    key: "project_collab_bal_1",
    category: "project_collab",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: `Movement in ${cleanLabel(c.projectName, "your project", 24)}`,
      body: `${c.openCount ?? 1} open item${(c.openCount ?? 1) === 1 ? "" : "s"} ready for your eyes in the shared board.`,
    }),
  },
  {
    key: "project_collab_bal_2",
    category: "project_collab",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: "Shared project pulse",
      body: `"${cleanLabel(c.projectName, "Shared project")}" has fresh activity and ${c.openCount ?? 1} open task${(c.openCount ?? 1) === 1 ? "" : "s"}.`,
    }),
  },
  {
    key: "project_collab_bal_3",
    category: "project_collab",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: "Quick sync on your project",
      body: `Jump into "${cleanLabel(c.projectName, "your shared project")}" — ${c.openCount ?? 1} item${(c.openCount ?? 1) === 1 ? "" : "s"} open.`,
    }),
  },
  {
    key: "project_collab_min_1",
    category: "project_collab",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: `${cleanLabel(c.projectName, "Project", 30)}`,
      body: `${c.openCount ?? 1} open shared task${(c.openCount ?? 1) === 1 ? "" : "s"} assigned or active.`,
    }),
  },
  {
    key: "project_collab_min_2",
    category: "project_collab",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: "Shared project update",
      body: `"${cleanLabel(c.projectName, "Shared project")}": ${c.openCount ?? 1} open item${(c.openCount ?? 1) === 1 ? "" : "s"}.`,
    }),
  },
  {
    key: "project_collab_min_3",
    category: "project_collab",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: "Team board activity",
      body: `Check "${cleanLabel(c.projectName, "Project")}" (${c.openCount ?? 1} open).`,
    }),
  },
  {
    key: "project_collab_priv_bal_1",
    category: "project_collab",
    tone: "balanced",
    privacySafe: true,
    render: (c) => ({
      title: "Shared project activity",
      body: `There are ${c.openCount ?? 1} open item${(c.openCount ?? 1) === 1 ? "" : "s"} on a shared board in Folio.`,
    }),
  },
  {
    key: "project_collab_priv_min_1",
    category: "project_collab",
    tone: "minimal",
    privacySafe: true,
    render: (c) => ({
      title: "Project update",
      body: `${c.openCount ?? 1} open item${(c.openCount ?? 1) === 1 ? "" : "s"} in a shared workspace.`,
    }),
  },

  // 7. note_spark (6 standard + 2 privacy)
  {
    key: "note_spark_bal_1",
    category: "note_spark",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: "Revisit a pinned thought",
      body: `"${cleanLabel(c.noteTitle, "Your recent note")}" is waiting — turn an idea into a next step?`,
    }),
  },
  {
    key: "note_spark_bal_2",
    category: "note_spark",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: "Fresh look at your notes",
      body: `Take 30 seconds to glance back at "${cleanLabel(c.noteTitle, "your note")}".`,
    }),
  },
  {
    key: "note_spark_bal_3",
    category: "note_spark",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: "Note worth a second look",
      body: `"${cleanLabel(c.noteTitle, "Recent note")}" might be ready for action or cleanup today.`,
    }),
  },
  {
    key: "note_spark_min_1",
    category: "note_spark",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: "Pinned note review",
      body: `"${cleanLabel(c.noteTitle, "Recent note")}" is ready for review in Notes.`,
    }),
  },
  {
    key: "note_spark_min_2",
    category: "note_spark",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: "Recent note",
      body: `Open "${cleanLabel(c.noteTitle, "Note")}" to review or schedule a follow-up.`,
    }),
  },
  {
    key: "note_spark_min_3",
    category: "note_spark",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: "Notes check-in",
      body: `Unscheduled note: "${cleanLabel(c.noteTitle, "Saved note")}".`,
    }),
  },
  {
    key: "note_spark_priv_bal_1",
    category: "note_spark",
    tone: "balanced",
    privacySafe: true,
    render: () => ({
      title: "A saved note is waiting",
      body: "Revisit one of your pinned or recent notes in Folio.",
    }),
  },
  {
    key: "note_spark_priv_min_1",
    category: "note_spark",
    tone: "minimal",
    privacySafe: true,
    render: () => ({
      title: "Notes review",
      body: "You have a pinned or recent note ready for review.",
    }),
  },

  // 8. feature_discovery (6 standard + 2 privacy)
  {
    key: "feature_discovery_bal_1",
    category: "feature_discovery",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title:
        c.suggestedModule === "habits"
          ? "Pair a daily habit with your work"
          : "Turn repeatable work into an Operation",
      body:
        c.suggestedModule === "habits"
          ? "Track one simple daily habit alongside your tasks in 20 seconds."
          : "Save a step-by-step checklist you can run cleanly whenever you need it.",
    }),
  },
  {
    key: "feature_discovery_bal_2",
    category: "feature_discovery",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title:
        c.suggestedModule === "habits"
          ? "Try the Habit Matrix"
          : "Explore Operations blueprints",
      body:
        c.suggestedModule === "habits"
          ? "Build quiet consistency with visual streaks and fast daily check-ins."
          : "Run reusable playbooks with live step progress instead of starting from scratch.",
    }),
  },
  {
    key: "feature_discovery_bal_3",
    category: "feature_discovery",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title:
        c.suggestedModule === "habits"
          ? "One small habit goes far"
          : "Less memory, cleaner execution",
      body:
        c.suggestedModule === "habits"
          ? "Add a low-friction routine in Habits and let Folio track your rhythm."
          : "Draft your first reusable checklist in Operations whenever you have a minute.",
    }),
  },
  {
    key: "feature_discovery_min_1",
    category: "feature_discovery",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title:
        c.suggestedModule === "habits"
          ? "Try Habits tracking"
          : "Try Operations playbooks",
      body:
        c.suggestedModule === "habits"
          ? "Track recurring daily or weekly routines in /app/habits."
          : "Create reusable step-by-step checklists in /app/operations.",
    }),
  },
  {
    key: "feature_discovery_min_2",
    category: "feature_discovery",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title:
        c.suggestedModule === "habits"
          ? "Module tip: Habits"
          : "Module tip: Operations",
      body:
        c.suggestedModule === "habits"
          ? "Add one recurring routine to track daily streaks."
          : "Save repeatable workflows as runnable Operations.",
    }),
  },
  {
    key: "feature_discovery_min_3",
    category: "feature_discovery",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title:
        c.suggestedModule === "habits"
          ? "Set up a first habit"
          : "Create a first Operation",
      body:
        c.suggestedModule === "habits"
          ? "Keep daily habits next to your existing workspace."
          : "Capture repeatable checklists for faster execution.",
    }),
  },
  {
    key: "feature_discovery_priv_bal_1",
    category: "feature_discovery",
    tone: "balanced",
    privacySafe: true,
    render: () => ({
      title: "Discover more of Folio",
      body: "Try a new tool in your workspace when you have a quiet minute.",
    }),
  },
  {
    key: "feature_discovery_priv_min_1",
    category: "feature_discovery",
    tone: "minimal",
    privacySafe: true,
    render: () => ({
      title: "Workspace tip",
      body: "Explore another module in your Folio workspace.",
    }),
  },

  // 9. cold_start (6 standard rotating across Habits, Tasks/Notes, Projects + 2 privacy)
  {
    key: "cold_start_bal_1",
    category: "cold_start",
    tone: "balanced",
    privacySafe: false,
    deepLinkOverride: "/app/habits",
    render: () => ({
      title: "Start with one tiny habit",
      body: "A clean desk is the best start. Add one daily habit you want to keep this week.",
    }),
  },
  {
    key: "cold_start_bal_2",
    category: "cold_start",
    tone: "balanced",
    privacySafe: false,
    deepLinkOverride: "/app/today",
    render: () => ({
      title: "Capture one thing for today",
      body: "Drop a quick task or note into Today so your mind stays light.",
    }),
  },
  {
    key: "cold_start_bal_3",
    category: "cold_start",
    tone: "balanced",
    privacySafe: false,
    deepLinkOverride: "/app/projects",
    render: () => ({
      title: "Map out a project space",
      body: "Create a calm project board for solo work or invite a teammate when ready.",
    }),
  },
  {
    key: "cold_start_min_1",
    category: "cold_start",
    tone: "minimal",
    privacySafe: false,
    deepLinkOverride: "/app/habits",
    render: () => ({
      title: "Add your first habit",
      body: "Set up one recurring daily habit to start tracking streaks.",
    }),
  },
  {
    key: "cold_start_min_2",
    category: "cold_start",
    tone: "minimal",
    privacySafe: false,
    deepLinkOverride: "/app/today",
    render: () => ({
      title: "Add a task or note",
      body: "Capture today's first priority in Folio.",
    }),
  },
  {
    key: "cold_start_min_3",
    category: "cold_start",
    tone: "minimal",
    privacySafe: false,
    deepLinkOverride: "/app/projects",
    render: () => ({
      title: "Create a first project",
      body: "Organize tasks, notes, and collaborators in one place.",
    }),
  },
  {
    key: "cold_start_priv_bal_1",
    category: "cold_start",
    tone: "balanced",
    privacySafe: true,
    deepLinkOverride: "/app/today",
    render: () => ({
      title: "Your Folio desk is ready",
      body: "Drop in one quick item whenever you're ready to get started.",
    }),
  },
  {
    key: "cold_start_priv_min_1",
    category: "cold_start",
    tone: "minimal",
    privacySafe: true,
    deepLinkOverride: "/app/today",
    render: () => ({
      title: "Workspace ready",
      body: "Open Folio to add your first item.",
    }),
  },

  // 10. all_done_celebration (6 standard + 2 privacy)
  {
    key: "all_done_celebration_bal_1",
    category: "all_done_celebration",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: "Clean sweep today",
      body: `All ${c.doneCount ?? 1} of today's items are checked off. Enjoy the quiet evening.`,
    }),
  },
  {
    key: "all_done_celebration_bal_2",
    category: "all_done_celebration",
    tone: "balanced",
    privacySafe: false,
    render: (c) => ({
      title: "You wrapped up everything",
      body: `${c.doneCount ?? 1} done, zero left open for today. Well earned.`,
    }),
  },
  {
    key: "all_done_celebration_bal_3",
    category: "all_done_celebration",
    tone: "balanced",
    privacySafe: false,
    render: () => ({
      title: "100% done for today",
      body: "Every scheduled habit and task is complete. Close the notebook and recharge.",
    }),
  },
  {
    key: "all_done_celebration_min_1",
    category: "all_done_celebration",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: "Today complete",
      body: `${c.doneCount ?? 1} item${(c.doneCount ?? 1) === 1 ? "" : "s"} completed. 0 remaining.`,
    }),
  },
  {
    key: "all_done_celebration_min_2",
    category: "all_done_celebration",
    tone: "minimal",
    privacySafe: false,
    render: () => ({
      title: "All daily items done",
      body: "Today's scheduled habits and tasks are complete.",
    }),
  },
  {
    key: "all_done_celebration_min_3",
    category: "all_done_celebration",
    tone: "minimal",
    privacySafe: false,
    render: (c) => ({
      title: "Daily summary: 100%",
      body: `${c.doneCount ?? 1} completed today with nothing left overdue.`,
    }),
  },
  {
    key: "all_done_celebration_priv_bal_1",
    category: "all_done_celebration",
    tone: "balanced",
    privacySafe: true,
    render: () => ({
      title: "All wrapped up today",
      body: "Everything on your slate is complete. Enjoy your downtime.",
    }),
  },
  {
    key: "all_done_celebration_priv_min_1",
    category: "all_done_celebration",
    tone: "minimal",
    privacySafe: true,
    render: () => ({
      title: "Day complete",
      body: "All scheduled items for today are done.",
    }),
  },
];

/**
 * Stage 4: Select a non-repeating template (excluding any templateKey sent
 * within the last 14 days, falling back to least-recently-used) and render
 * length-bounded, privacy-safe push copy.
 */
export function renderNudgeMessage(
  candidate: NudgeCandidate,
  options: {
    tone: NudgeTone;
    privacyMode: boolean;
    history: readonly NudgeHistoryEntry[];
    localDateKey: string;
  }
): RenderedNudgeMessage {
  const pool = NUDGE_TEMPLATE_CATALOG.filter(
    (tpl) =>
      tpl.category === candidate.category &&
      tpl.tone === options.tone &&
      tpl.privacySafe === options.privacyMode
  );

  // Defensive fallback to same privacy mode across tones if pool ever empty
  const activePool =
    pool.length > 0
      ? pool
      : NUDGE_TEMPLATE_CATALOG.filter(
          (tpl) =>
            tpl.category === candidate.category &&
            tpl.privacySafe === options.privacyMode
        );

  const recentUsageByKey = new Map<string, number>();
  for (const entry of options.history) {
    if (entry.deliveryStatus === "failed_expired") continue;
    const diff = dateKeyDiffDays(options.localDateKey, entry.localDateKey);
    if (diff >= 0 && diff < NUDGE_TEMPLATE_LOOKBACK_DAYS) {
      const prev = recentUsageByKey.get(entry.templateKey) ?? 0;
      if (entry.sentAt > prev) {
        recentUsageByKey.set(entry.templateKey, entry.sentAt);
      }
    }
  }

  const unused = activePool.filter((tpl) => !recentUsageByKey.has(tpl.key));
  const selected =
    unused.length > 0
      ? unused[0]!
      : [...activePool].sort((a, b) => {
          const aUsed = recentUsageByKey.get(a.key) ?? 0;
          const bUsed = recentUsageByKey.get(b.key) ?? 0;
          if (aUsed !== bUsed) return aUsed - bUsed;
          return a.key.localeCompare(b.key);
        })[0]!;

  const safeContext: NudgeCandidate["context"] = options.privacyMode
    ? {
        streakDays: candidate.context.streakDays,
        doneCount: candidate.context.doneCount,
        remainingCount: candidate.context.remainingCount,
        dueCount: candidate.context.dueCount,
        overdueCount: candidate.context.overdueCount,
        completedSteps: candidate.context.completedSteps,
        totalSteps: candidate.context.totalSteps,
        pendingCount: candidate.context.pendingCount,
        openCount: candidate.context.openCount,
      }
    : candidate.context;
  const finalRendered = selected.render(safeContext);

  return {
    category: candidate.category,
    templateKey: selected.key,
    title: clampCopy(finalRendered.title, NUDGE_TITLE_MAX_LEN),
    body: clampCopy(finalRendered.body, NUDGE_BODY_MAX_LEN),
    deepLink: selected.deepLinkOverride ?? candidate.deepLink,
    privacyMode: options.privacyMode,
    tone: options.tone,
  };
}

/**
 * Full Stages 2–4 selection helper (also used read-only by the Settings Live
 * Preview, bypassing Stage 1 hour/activity gates).
 */
export function selectAndRenderBestNudge(params: {
  snapshot: NudgeWorkspaceSnapshot;
  history: readonly NudgeHistoryEntry[];
  localDateKey: string;
  tone: NudgeTone;
  privacyMode: boolean;
}): {
  winner: ScoredNudgeCandidate;
  rendered: RenderedNudgeMessage;
  allScored: ScoredNudgeCandidate[];
} | null {
  const candidates = generateNudgeCandidates(
    params.snapshot,
    params.history,
    params.localDateKey
  );
  if (candidates.length === 0) return null;

  const scored = scoreCandidates(
    candidates,
    params.snapshot,
    params.history,
    params.localDateKey
  );
  const winner = scored[0];
  if (!winner) return null;

  const rendered = renderNudgeMessage(winner, {
    tone: params.tone,
    privacyMode: params.privacyMode,
    history: params.history,
    localDateKey: params.localDateKey,
  });

  return { winner, rendered, allScored: scored };
}

/**
 * Fatigue backoff spacing calculator applied strictly on confirmed push
 * delivery (never touches manual `enabled`).
 */
export function computeNextBackoffState(
  currentIgnoredStreak: number,
  nowMs: number
): NudgeBackoffState {
  const nextStreak = Math.max(0, Math.floor(currentIgnoredStreak)) + 1;

  if (nextStreak <= 2) {
    return {
      ignoredStreak: nextStreak,
      nextEligibleAt: nowMs + 20 * HOUR_MS,
      autoPausedAt: null,
    };
  }
  if (nextStreak <= 5) {
    return {
      ignoredStreak: nextStreak,
      nextEligibleAt: nowMs + 3 * DAY_MS,
      autoPausedAt: null,
    };
  }
  if (nextStreak <= 8) {
    return {
      ignoredStreak: nextStreak,
      nextEligibleAt: nowMs + 7 * DAY_MS,
      autoPausedAt: null,
    };
  }
  return {
    ignoredStreak: nextStreak,
    nextEligibleAt: null,
    autoPausedAt: nowMs,
  };
}
