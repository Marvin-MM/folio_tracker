import { z } from "zod";

export const PageViewKindSchema = z.enum([
  "inbox",
  "today",
  "upcoming",
  "reminders",
  "notes",
  "habits",
  "habit_circle",
  "day_ledger",
  "project",
  "operations",
  "operation_detail",
  "operation_edit",
  "operation_run",
  "explore",
  "settings",
  "admin",
  "other",
]);

export type PageViewKind = z.infer<typeof PageViewKindSchema>;

export const PageContextSchema = z.object({
  route: z.string().min(1).max(300),
  viewKind: PageViewKindSchema,
  activeEntityId: z.string().min(1).max(128).nullable().optional(),
  activeProjectId: z.string().min(1).max(128).nullable().optional(),
  selectedTab: z.string().min(1).max(64).nullable().optional(),
  dateKey: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  timezone: z.string().min(1).max(100).optional(),
});

export type PageContext = z.infer<typeof PageContextSchema>;

export const ObservedUiChangeSourceSchema = z.enum([
  "keyboard",
  "pointer",
  "mouse",
  "touch",
  "programmatic",
  "unknown",
]);

export type ObservedUiChangeSource = z.infer<
  typeof ObservedUiChangeSourceSchema
>;

export const ObservedUiChangeSchema = z.object({
  ref: z.string().min(1).max(120),
  component: z.string().min(1).max(80),
  label: z.string().max(160),
  key: z.string().min(1).max(64),
  valuePreview: z.string().max(160).nullable(),
  reason: z.string().max(80).nullable().optional(),
  source: ObservedUiChangeSourceSchema,
  timestampMs: z.number().int().positive(),
});

export type ObservedUiChange = z.infer<typeof ObservedUiChangeSchema>;
