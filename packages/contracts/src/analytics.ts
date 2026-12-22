import { z } from "zod";

export const WORKSPACE_ANALYTICS_METRICS = [
  "overview",
  "task_status",
  "task_completion",
  "reminder_status",
  "habit_checkins",
  "habit_daily_trend",
  "project_task_breakdown",
  "task_priority_breakdown",
] as const;

export const WorkspaceAnalyticsInputSchema = z.object({
  metric: z.enum(WORKSPACE_ANALYTICS_METRICS),
  scope: z.enum(["workspace", "personal", "project"]).default("workspace"),
  projectName: z.string().trim().min(1).max(120).optional(),
  days: z.number().int().min(1).max(30).default(7),
});
export type WorkspaceAnalyticsInput = z.infer<typeof WorkspaceAnalyticsInputSchema>;

export const ANALYTICS_CHART_HINTS = [
  "area",
  "bar",
  "horizontal_bar",
  "donut",
  "kpi_bar",
] as const;
export type AnalyticsChartHint = (typeof ANALYTICS_CHART_HINTS)[number];

export const WorkspaceAnalyticsResultSchema = z.object({
  kind: z.literal("workspace.analytics"),
  title: z.string().min(1).max(100),
  scopeLabel: z.string().min(1).max(120),
  description: z.string().min(1).max(240),
  timezone: z.string().min(1).max(100),
  chartHint: z.enum(ANALYTICS_CHART_HINTS).optional(),
  completionRatePercent: z.number().int().min(0).max(100).optional(),
  period: z.object({ from: z.iso.date(), through: z.iso.date() }).optional(),
  points: z.array(z.object({
    id: z.string().min(1).max(64),
    label: z.string().min(1).max(80),
    value: z.number().int().nonnegative(),
  })).min(1).max(30),
});
export type WorkspaceAnalyticsResult = z.infer<typeof WorkspaceAnalyticsResultSchema>;

export const VISUAL_TONES = ["neutral", "done", "reminder", "overdue", "collab"] as const;
export type VisualTone = (typeof VISUAL_TONES)[number];

export const VisualKpiItemSchema = z.object({
  label: z.string().trim().min(1).max(60),
  value: z.string().trim().min(1).max(40),
  detail: z.string().trim().max(100).optional(),
  tone: z.enum(VISUAL_TONES).default("neutral"),
});

export const VisualChartSeriesSchema = z.object({
  key: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(60),
  tone: z.enum(VISUAL_TONES).default("neutral"),
});

export const VisualChartDatumSchema = z.record(
  z.string().min(1).max(40),
  z.union([z.string().max(80), z.number().finite()])
);

const VisualTitleFields = {
  title: z.string().trim().min(1).max(100).optional(),
  description: z.string().trim().max(200).optional(),
};

const VisualCellValueSchema = z.union([z.string().max(80), z.number().finite()]);

const VisualChartFields = {
  ...VisualTitleFields,
  xKey: z.string().trim().min(1).max(40),
  unit: z.string().trim().max(20).optional(),
  series: z.array(VisualChartSeriesSchema).min(1).max(4),
  data: z.array(VisualChartDatumSchema).min(1).max(36),
  yDomain: z.enum(["auto", "percent"]).default("auto"),
};

/** Pillar 2 — declarative visual blocks Panda may compose after a verified read. */
export const KpiStripBlockSchema = z.object({
  type: z.literal("kpi_strip"),
  items: z.array(VisualKpiItemSchema.extend({
    delta: z.string().trim().max(24).optional(),
  })).min(1).max(4),
});

export const LeaderboardBlockSchema = z.object({
  type: z.literal("leaderboard"),
  ...VisualTitleFields,
  metricLabel: z.string().trim().min(1).max(40).default("Score"),
  unit: z.string().trim().max(12).optional(),
  rows: z.array(z.object({
    label: z.string().trim().min(1).max(120),
    value: z.number().finite().min(0),
    max: z.number().finite().positive().default(100),
    displayValue: z.string().trim().max(32).optional(),
    tone: z.enum(VISUAL_TONES).default("neutral"),
    badges: z.array(z.string().trim().min(1).max(32)).max(3).default([]),
    stats: z.array(z.object({
      label: z.string().trim().min(1).max(32),
      value: z.string().trim().min(1).max(32),
    })).max(6).default([]),
    trend: z.array(z.object({
      label: z.string().trim().min(1).max(12),
      value: z.number().finite().nullable(),
    })).max(24).default([]),
  })).min(1).max(80),
});

export const BarChartBlockSchema = z.object({
  type: z.literal("bar_chart"),
  ...VisualChartFields,
  orientation: z.enum(["vertical", "horizontal"]).default("vertical"),
  stacked: z.boolean().default(false),
});
export const LineChartBlockSchema = z.object({ type: z.literal("line_chart"), ...VisualChartFields });
export const AreaChartBlockSchema = z.object({ type: z.literal("area_chart"), ...VisualChartFields });
export const DonutChartBlockSchema = z.object({ type: z.literal("donut_chart"), ...VisualChartFields });

export const ComparisonTableBlockSchema = z.object({
  type: z.literal("comparison_table"),
  ...VisualTitleFields,
  subjects: z.array(z.object({
    key: z.string().trim().min(1).max(40),
    label: z.string().trim().min(1).max(60),
  })).min(2).max(4),
  metrics: z.array(z.object({
    label: z.string().trim().min(1).max(60),
    unit: z.string().trim().max(12).optional(),
    higherIsBetter: z.boolean().optional(),
    values: z.record(z.string().min(1).max(40), VisualCellValueSchema),
  })).min(1).max(12),
});

const ProgressListBlockSchema = z.object({
  type: z.literal("progress_list"),
  title: z.string().trim().min(1).max(100).optional(),
  items: z.array(z.object({
    label: z.string().trim().min(1).max(100),
    value: z.number().nonnegative(),
    max: z.number().positive(),
    displayValue: z.string().trim().max(40).optional(),
    sublabel: z.string().trim().max(120).optional(),
    tone: z.enum(VISUAL_TONES).default("neutral"),
  })).min(1).max(20),
});

const CalloutBlockSchema = z.object({
  type: z.literal("callout"),
  tone: z.enum(VISUAL_TONES).default("neutral"),
  title: z.string().trim().min(1).max(100).optional(),
  body: z.string().trim().min(1).max(400),
});

export const WorkspaceVisualBlockSchema = z.discriminatedUnion("type", [
  KpiStripBlockSchema,
  LeaderboardBlockSchema,
  BarChartBlockSchema,
  LineChartBlockSchema,
  AreaChartBlockSchema,
  DonutChartBlockSchema,
  ComparisonTableBlockSchema,
  ProgressListBlockSchema,
  CalloutBlockSchema,
]);
export type WorkspaceVisualBlock = z.infer<typeof WorkspaceVisualBlockSchema>;

/** What a drawn visual may ask for: named views over verified numbers, never the numbers themselves. */
export const WorkspaceVisualInputSchema = z.object({
  title: z.string().trim().min(1).max(120),
  subtitle: z.string().trim().max(200).optional(),
  scopeLabel: z.string().trim().max(120).optional(),
  blocks: z.array(WorkspaceVisualBlockSchema).min(1).max(6),
});
export type WorkspaceVisualInput = z.infer<typeof WorkspaceVisualInputSchema>;

/** Every block a stored visual may contain (legacy `renderVisualReport` blocks included). */
export const VisualReportBlockSchema = z.discriminatedUnion("type", [
  KpiStripBlockSchema,
  LeaderboardBlockSchema,
  BarChartBlockSchema,
  LineChartBlockSchema,
  AreaChartBlockSchema,
  DonutChartBlockSchema,
  ComparisonTableBlockSchema,
  z.object({
    type: z.literal("kpi_grid"),
    items: z.array(VisualKpiItemSchema).min(1).max(6),
  }),
  z.object({
    type: z.literal("chart"),
    chartType: z.enum(["bar", "horizontal_bar", "line", "area", "donut", "stacked_bar"]),
    title: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().max(200).optional(),
    xKey: z.string().trim().min(1).max(40),
    unit: z.string().trim().max(20).optional(),
    series: z.array(VisualChartSeriesSchema).min(1).max(4),
    data: z.array(VisualChartDatumSchema).min(1).max(31),
  }),
  ProgressListBlockSchema,
  z.object({
    type: z.literal("table"),
    title: z.string().trim().min(1).max(100).optional(),
    columns: z.array(z.object({
      key: z.string().trim().min(1).max(40),
      label: z.string().trim().min(1).max(60),
      align: z.enum(["left", "right"]).default("left"),
    })).min(1).max(5),
    rows: z.array(z.record(
      z.string().min(1).max(40),
      z.union([z.string().max(160), z.number().finite()])
    )).min(1).max(25),
  }),
  CalloutBlockSchema,
]);
export type VisualReportBlock = z.infer<typeof VisualReportBlockSchema>;

export const VisualReportInputSchema = z.object({
  title: z.string().trim().min(1).max(120),
  subtitle: z.string().trim().max(200).optional(),
  scopeLabel: z.string().trim().max(120).optional(),
  blocks: z.array(VisualReportBlockSchema).min(1).max(6),
});
export type VisualReportInput = z.infer<typeof VisualReportInputSchema>;

export const VisualReportResultSchema = VisualReportInputSchema.extend({
  kind: z.literal("workspace.visual_report"),
});
export type VisualReportResult = z.infer<typeof VisualReportResultSchema>;

/**
 * Payload of the `data-visual-report` message part. While Panda is still writing
 * the visual, the server re-sends the part (same id) with every block and row
 * that is complete so far, so `blocks` may be empty when `status` is "streaming".
 */
export const StreamedVisualReportSchema = VisualReportInputSchema.extend({
  kind: z.literal("workspace.visual_report"),
  status: z.enum(["streaming", "complete"]).default("complete"),
  blocks: z.array(VisualReportBlockSchema).max(6),
}).refine((report) => report.status === "streaming" || report.blocks.length > 0, {
  message: "A finished visual needs at least one block.",
});
export type StreamedVisualReport = z.infer<typeof StreamedVisualReportSchema>;

// ─────────────────────────────────────────────────────────────────────────────
// Habit range / yearly analytics (`getHabitAnalyticsRange`)
// ─────────────────────────────────────────────────────────────────────────────
export const HABIT_ANALYTICS_RANGE_PRESETS = [
  "this_month",
  "last_month",
  "last_90_days",
  "year_to_date",
  "last_year",
  "all_time",
] as const;
export const HABIT_ANALYTICS_RANGE_SORTS = [
  "consistency_desc",
  "consistency_asc",
  "streak_desc",
  "missed_desc",
] as const;

export const HabitAnalyticsRangeInputSchema = z.object({
  preset: z.enum(HABIT_ANALYTICS_RANGE_PRESETS).optional()
    .describe("Use year_to_date for 'this year' / 'across the year'. Omit when startDate/endDate are given."),
  startDate: z.iso.date().optional(),
  endDate: z.iso.date().optional(),
  habitQuery: z.string().trim().min(1).max(120).optional()
    .describe("Only habits whose title matches, e.g. 'Exercise' for one habit's monthly trend."),
  groupDuplicatesByTitle: z.boolean().default(true),
  sortBy: z.enum(HABIT_ANALYTICS_RANGE_SORTS).default("consistency_desc"),
  includeArchived: z.boolean().default(true),
}).refine(({ startDate, endDate }) => !startDate || !endDate || startDate <= endDate, {
  message: "The date range must start on or before its end.",
  path: ["endDate"],
});
export type HabitAnalyticsRangeInput = z.infer<typeof HabitAnalyticsRangeInputSchema>;

const HabitRangeMonthPointSchema = z.object({
  monthKey: z.string().regex(/^\d{4}-\d{2}$/),
  label: z.string().min(1).max(12),
  ratePct: z.number().min(0).max(100).nullable(),
  achievedUnits: z.number().int().nonnegative(),
  targetUnits: z.number().int().nonnegative(),
});

const HabitRangeHighlightSchema = z.object({
  title: z.string().min(1).max(300),
  ratePct: z.number().min(0).max(100),
  tiedTitles: z.array(z.string().max(300)).max(80),
});

export const HabitAnalyticsRangeResultSchema = z.object({
  kind: z.literal("habit.analytics_range"),
  timezone: z.string().min(1).max(100),
  range: z.object({
    preset: z.union([z.enum(HABIT_ANALYTICS_RANGE_PRESETS), z.literal("custom")]),
    startDate: z.iso.date(),
    endDate: z.iso.date(),
    label: z.string().min(1).max(120),
  }),
  todayDateKey: z.iso.date(),
  grouping: z.enum(["series", "habit"]),
  sortBy: z.enum(HABIT_ANALYTICS_RANGE_SORTS),
  habitQuery: z.string().max(120).nullable(),
  totalHabitRows: z.number().int().nonnegative(),
  totalSeries: z.number().int().nonnegative(),
  duplicateRowsMerged: z.number().int().nonnegative(),
  minEligibleDays: z.number().int().nonnegative(),
  averageHabitRatePct: z.number().min(0).max(100).nullable(),
  weightedRatePct: z.number().min(0).max(100).nullable(),
  totalCompletedDays: z.number().int().nonnegative(),
  totalMissedDays: z.number().int().nonnegative(),
  best: HabitRangeHighlightSchema.nullable(),
  worst: HabitRangeHighlightSchema.nullable(),
  sustainedMinMonths: z.number().int().nonnegative(),
  bestSustained: HabitRangeHighlightSchema.nullable(),
  worstSustained: HabitRangeHighlightSchema.nullable(),
  bestMonth: HabitRangeMonthPointSchema.nullable(),
  worstMonth: HabitRangeMonthPointSchema.nullable(),
  monthlyTrend: z.array(HabitRangeMonthPointSchema).max(240),
  series: z.array(z.object({
    seriesId: z.string().min(1).max(200),
    title: z.string().min(1).max(300),
    memberHabitIds: z.array(z.string().min(1).max(128)).max(60),
    memberTitles: z.array(z.string().max(300)).max(60),
    isArchived: z.boolean(),
    cadenceType: z.enum(["daily", "specific_days", "weekly_target"]),
    activeMonths: z.number().int().nonnegative(),
    completedDays: z.number().int().nonnegative(),
    missedDays: z.number().int().nonnegative(),
    skippedDays: z.number().int().nonnegative(),
    unloggedDays: z.number().int().nonnegative(),
    scheduledElapsedDays: z.number().int().nonnegative(),
    achievedUnits: z.number().int().nonnegative(),
    targetUnits: z.number().int().nonnegative(),
    completionRatePct: z.number().min(0).max(100).nullable(),
    currentStreak: z.number().int().nonnegative(),
    bestStreak: z.number().int().nonnegative(),
    streakUnit: z.enum(["days", "weeks"]),
    eligibleForRanking: z.boolean(),
    monthly: z.array(HabitRangeMonthPointSchema).max(240),
  })).max(400),
});
export type HabitAnalyticsRangeResult = z.infer<typeof HabitAnalyticsRangeResultSchema>;

// ─────────────────────────────────────────────────────────────────────────────
// Pillar 3 — strict sandboxed Open Generative UI (streamed `widget` blocks)
// ─────────────────────────────────────────────────────────────────────────────
export const SANDBOXED_UI_LIMITS = {
  title: 80,
  css: 12_000,
  html: 24_000,
  jsFunctions: 24_000,
  jsExpression: 2_000,
  jsExpressions: 20,
  promptText: 300,
  minHeight: 120,
  maxHeight: 900,
} as const;

export const SandboxedUiInputSchema = z.object({
  title: z.string().trim().min(1).max(SANDBOXED_UI_LIMITS.title),
  initialHeight: z.number().int().min(SANDBOXED_UI_LIMITS.minHeight).max(SANDBOXED_UI_LIMITS.maxHeight).default(360),
  css: z.string().max(SANDBOXED_UI_LIMITS.css).default(""),
  html: z.string().min(1).max(SANDBOXED_UI_LIMITS.html),
  jsFunctions: z.string().max(SANDBOXED_UI_LIMITS.jsFunctions).default(""),
  jsExpressions: z.array(z.string().max(SANDBOXED_UI_LIMITS.jsExpression)).max(SANDBOXED_UI_LIMITS.jsExpressions).default([]),
});
export type SandboxedUiInput = z.infer<typeof SandboxedUiInputSchema>;

export const SandboxedUiResultSchema = SandboxedUiInputSchema.extend({
  kind: z.literal("workspace.sandboxed_ui"),
});
export type SandboxedUiResult = z.infer<typeof SandboxedUiResultSchema>;

/**
 * Payload of the `data-sandboxed-ui` message part. "streaming" carries only
 * markup and styles (never scripts) for a live preview; the scripts arrive with
 * "complete", after the whole widget has passed screening.
 */
export const StreamedSandboxedUiSchema = z.discriminatedUnion("status", [
  z.object({
    kind: z.literal("workspace.sandboxed_ui"),
    status: z.literal("streaming"),
    title: SandboxedUiInputSchema.shape.title,
    css: z.string().max(SANDBOXED_UI_LIMITS.css),
    html: z.string().max(SANDBOXED_UI_LIMITS.html),
  }),
  SandboxedUiResultSchema.extend({ status: z.literal("complete") }),
  z.object({
    kind: z.literal("workspace.sandboxed_ui"),
    status: z.literal("blocked"),
    title: SandboxedUiInputSchema.shape.title,
    message: z.string().min(1).max(300),
  }),
]);
export type StreamedSandboxedUi = z.infer<typeof StreamedSandboxedUiSchema>;

/** The ONLY action a generated widget may request from Panda. */
export const SandboxedUiPromptMessageSchema = z.strictObject({
  type: z.literal("sendPrompt"),
  text: z.string().trim().min(1).max(SANDBOXED_UI_LIMITS.promptText),
});
/** Host-only telemetry emitted by the sandbox bootstrap (never triggers an action). */
export const SandboxedUiTelemetryMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("panda:resize"), height: z.number().finite().min(0).max(20_000) }),
  z.strictObject({ type: z.literal("panda:error"), message: z.string().max(300) }),
  z.strictObject({ type: z.literal("panda:ready") }),
]);

// ─────────────────────────────────────────────────────────────────────────────
// Pre-flight scope gate notice
// ─────────────────────────────────────────────────────────────────────────────
export const SCOPE_GUARD_CATEGORIES = [
  "workspace_action",
  "workspace_analytics",
  "workspace_operation_draft",
  "app_help",
  "out_of_scope",
  "adversarial_injection",
] as const;
export type ScopeGuardCategory = (typeof SCOPE_GUARD_CATEGORIES)[number];

export const ScopeGuardNoticeSchema = z.object({
  kind: z.literal("scope_guard"),
  category: z.enum(["out_of_scope", "adversarial_injection"]),
  message: z.string().min(1).max(600),
  suggestions: z.array(z.object({
    label: z.string().trim().min(1).max(60),
    prompt: z.string().trim().min(1).max(300),
  })).max(3),
});
export type ScopeGuardNotice = z.infer<typeof ScopeGuardNoticeSchema>;
