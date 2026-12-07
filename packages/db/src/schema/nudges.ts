import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { ulid } from "ulidx";
import { users } from "./auth";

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

export const userNudgePreferences = sqliteTable(
  "user_nudge_preferences",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
    preferredLocalHour: integer("preferred_local_hour", { mode: "number" }),
    tone: text("tone", { enum: NUDGE_TONES }).notNull().default("balanced"),
    privacyMode: integer("privacy_mode", { mode: "boolean" })
      .notNull()
      .default(false),
    ignoredStreak: integer("ignored_streak", { mode: "number" })
      .notNull()
      .default(0),
    nextEligibleAt: integer("next_eligible_at", { mode: "number" }),
    autoPausedAt: integer("auto_paused_at", { mode: "number" }),
    updatedAt: integer("updated_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now()),
  },
  (table) => [
    index("user_nudge_prefs_enabled_paused_idx").on(
      table.enabled,
      table.autoPausedAt
    ),
    check(
      "user_nudge_prefs_preferred_hour_check",
      sql`${table.preferredLocalHour} IS NULL OR (${table.preferredLocalHour} >= 7 AND ${table.preferredLocalHour} <= 21)`
    ),
    check(
      "user_nudge_prefs_tone_check",
      sql`${table.tone} IN ('balanced', 'minimal')`
    ),
    check(
      "user_nudge_prefs_ignored_streak_check",
      sql`${table.ignoredStreak} >= 0`
    ),
  ]
);

export const systemNudgeLogs = sqliteTable(
  "system_nudge_logs",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => ulid()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    localDateKey: text("local_date_key").notNull(),
    category: text("category", { enum: SYSTEM_NUDGE_CATEGORIES }).notNull(),
    templateKey: text("template_key").notNull(),
    deepLink: text("deep_link").notNull(),
    deliveryStatus: text("delivery_status", {
      enum: SYSTEM_NUDGE_DELIVERY_STATUSES,
    })
      .notNull()
      .default("claimed"),
    sentAt: integer("sent_at", { mode: "number" })
      .notNull()
      .$defaultFn(() => Date.now()),
    clickedAt: integer("clicked_at", { mode: "number" }),
  },
  (table) => [
    uniqueIndex("system_nudge_logs_user_local_date_uq").on(
      table.userId,
      table.localDateKey
    ),
    index("system_nudge_logs_user_sent_idx").on(table.userId, table.sentAt),
    index("system_nudge_logs_analytics_idx").on(
      table.sentAt,
      table.category,
      table.deliveryStatus
    ),
    check(
      "system_nudge_logs_category_check",
      sql`${table.category} IN ('habit_streak_save', 'habit_momentum', 'task_focus', 'operation_resume', 'circle_social', 'project_collab', 'note_spark', 'feature_discovery', 'cold_start', 'all_done_celebration')`
    ),
    check(
      "system_nudge_logs_delivery_status_check",
      sql`${table.deliveryStatus} IN ('claimed', 'delivered', 'failed_expired')`
    ),
  ]
);

export type UserNudgePreferencesRecord =
  typeof userNudgePreferences.$inferSelect;
export type NewUserNudgePreferencesRecord =
  typeof userNudgePreferences.$inferInsert;
export type SystemNudgeLogRecord = typeof systemNudgeLogs.$inferSelect;
export type NewSystemNudgeLogRecord = typeof systemNudgeLogs.$inferInsert;
