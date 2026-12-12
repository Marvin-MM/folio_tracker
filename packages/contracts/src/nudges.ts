import { z } from "zod";

export const NUDGE_TONES = ["balanced", "minimal"] as const;
export type NudgeTone = (typeof NUDGE_TONES)[number];

export const SYSTEM_NUDGE_CATEGORIES = [
  "habit_streak_save",
  "habit_momentum",
  "task_focus",
  "operation_resume",
  "circle_social",
  "project_collab",
  "note_spark",
  "feature_discovery",
  "cold_start",
  "all_done_celebration",
] as const;
export type SystemNudgeCategory = (typeof SYSTEM_NUDGE_CATEGORIES)[number];

export const SYSTEM_NUDGE_DELIVERY_STATUSES = [
  "claimed",
  "delivered",
  "failed_expired",
] as const;
export type SystemNudgeDeliveryStatus =
  (typeof SYSTEM_NUDGE_DELIVERY_STATUSES)[number];

export const NUDGE_SUPPRESSION_REASONS = [
  "no_push_subscription",
  "manually_disabled",
  "fatigue_auto_paused",
  "quiet_hours",
  "hour_mismatch",
  "already_sent_today",
  "recently_active",
  "fatigue_backoff_active",
  "explicit_evening_checkin_overlap",
  "no_candidate",
] as const;
export type NudgeSuppressionReason =
  (typeof NUDGE_SUPPRESSION_REASONS)[number];

export const ULID_REGEX = /^[0-9A-HJKMNP-TV-Z]{26}$/;

export const nudgeToneSchema = z.enum(NUDGE_TONES);
export const systemNudgeCategorySchema = z.enum(SYSTEM_NUDGE_CATEGORIES);
export const systemNudgeDeliveryStatusSchema = z.enum(
  SYSTEM_NUDGE_DELIVERY_STATUSES
);

export const updateNudgePreferencesSchema = z.object({
  enabled: z.boolean().optional(),
  preferredLocalHour: z.number().int().min(7).max(21).nullable().optional(),
  tone: nudgeToneSchema.optional(),
  privacyMode: z.boolean().optional(),
});
export type UpdateNudgePreferencesInput = z.infer<
  typeof updateNudgePreferencesSchema
>;

export const previewNudgeOptionsSchema = z.object({
  tone: nudgeToneSchema.optional(),
  privacyMode: z.boolean().optional(),
});
export type PreviewNudgeOptionsInput = z.infer<
  typeof previewNudgeOptionsSchema
>;

export const markNudgeOpenedSchema = z.object({
  nudgeId: z.string().trim().regex(ULID_REGEX, "Invalid nudge identifier."),
});
export type MarkNudgeOpenedInput = z.infer<typeof markNudgeOpenedSchema>;

export const adminNudgePeriodSchema = z.object({
  days: z.union([z.literal(7), z.literal(30)]).default(7),
});
export type AdminNudgePeriodInput = z.infer<typeof adminNudgePeriodSchema>;

export interface UserNudgePreferencesDto {
  userId: string;
  enabled: boolean;
  preferredLocalHour: number | null;
  tone: NudgeTone;
  privacyMode: boolean;
  ignoredStreak: number;
  nextEligibleAt: number | null;
  autoPausedAt: number | null;
  updatedAt: number;
}

export interface NudgePreviewDto {
  category: SystemNudgeCategory;
  templateKey: string;
  title: string;
  body: string;
  deepLink: string;
  score: number;
  tone: NudgeTone;
  privacyMode: boolean;
  smartDefaultHour: number;
  hasActiveHabits: boolean;
  hasEveningCheckinOverlap: boolean;
}

export interface AdminNudgeDailyPoint {
  dateKey: string;
  delivered: number;
  clicked: number;
  failedExpired: number;
}

export interface AdminNudgeCategoryRow {
  category: SystemNudgeCategory;
  delivered: number;
  clicked: number;
  ctrPercent: number;
  lastSentAt: number | null;
}

export interface AdminNudgeAnalyticsDto {
  periodDays: 7 | 30;
  generatedAtMs: number;
  kpis: {
    pushEnabledUsers: number;
    optedInUsers: number;
    deliveredCount: number;
    clickedCount: number;
    ctrPercent: number;
    autoPausedUsers: number;
  };
  dailySeries: AdminNudgeDailyPoint[];
  categoryPerformance: AdminNudgeCategoryRow[];
}

export interface AdminNudgeDryRunDto {
  evaluatedAtMs: number;
  totalPushUsers: number;
  eligibleNextTick: number;
  suppressedByReason: Partial<Record<NudgeSuppressionReason, number>>;
  predictedByCategory: Partial<Record<SystemNudgeCategory, number>>;
}

export interface UserNudgeStatusDto {
  eligibleNow: boolean;
  reason: NudgeSuppressionReason | null;
  localDateKey: string;
  localHour: number;
  targetLocalHour: number;
  timezone: string;
  lastActiveAt: number | null;
  lastDeliveredAt: number | null;
  deliveredTodayAt: number | null;
  explicitEveningCheckinTime: string | null;
}

export type CronJobId =
  | "system-daily-nudge-dispatcher"
  | "habit-nudge-dispatcher"
  | "reconcile-undispatched-reminders"
  | "habit-review-digest-cron"
  | "far-future-reminder-sweeper"
  | "operation-staleness-audit-cron";

export interface AdminCronHeartbeatDto {
  jobId: CronJobId;
  schedule: string;
  lastRunAt: number | null;
  status: "ok" | "error" | "never";
  summary: string | null;
}

export type InngestSyncHealthState =
  | "synced"
  | "pending_verification"
  | "stale"
  | "error"
  | "never_synced";

export interface InngestLastSyncAttemptDto {
  syncedAt: number;
  ok: boolean;
  status: number;
  modified: boolean;
  functionCount: number;
  serveUrl: string | null;
  message: string | null;
}

export interface InngestSyncHealthDto {
  state: InngestSyncHealthState;
  reasons: string[];
  lastSync: InngestLastSyncAttemptDto | null;
}

export interface AdminInngestSyncResultDto {
  syncedAt: number;
  ok: boolean;
  status: number;
  modified: boolean;
  functionCount: number;
  serveUrl: string | null;
  message: string;
}

export interface AdminPipelineDiagnosticsDto {
  generatedAtMs: number;
  inngest: {
    mode: "cloud" | "dev";
    hasEventKey: boolean;
    hasSigningKey: boolean;
    inngestDevEnvSet: boolean;
    vercelEnv: string | null;
    concurrencyLimit: number;
    cronConcurrencyLimit: number;
  };
  serveUrl: string | null;
  syncHealth: InngestSyncHealthDto;
  vapidStatus: "ready" | "missing" | "invalid";
  redisBackend: "upstash" | "local_redis" | "memory";
  redisStatus: "healthy" | "fallback" | "degraded";
  redisLatencyMs: number | null;
  reminders: {
    scheduledUpcomingCount: number;
    overdueScheduledCount: number;
    undispatchedCount: number;
    activePushSubscriptionsCount: number;
  };
  cronHeartbeats: AdminCronHeartbeatDto[];
}

export interface AdminManualTickResultDto {
  executedAtMs: number;
  candidatesChecked: number;
  delivered: number;
  failedExpired: number;
  skipped: number;
  skippedByReason: Partial<Record<NudgeSuppressionReason, number>>;
  alreadyClaimed: number;
  transientErrors: number;
}

export interface AdminReconcileRemindersResultDto {
  executedAtMs: number;
  reconciledReminders: number;
  reconciledNotifications: number;
}
