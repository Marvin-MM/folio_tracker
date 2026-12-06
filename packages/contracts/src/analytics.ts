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

export const VisualReportBlockSchema = z.discriminatedUnion("type", [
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
  z.object({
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
  }),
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
  z.object({
    type: z.literal("callout"),
    tone: z.enum(VISUAL_TONES).default("neutral"),
    title: z.string().trim().min(1).max(100).optional(),
    body: z.string().trim().min(1).max(400),
  }),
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
