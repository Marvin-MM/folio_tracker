import { z } from "zod";

export const WORKSPACE_READ_ENTITIES = ["projects", "tasks", "notes", "reminders", "habits", "operations"] as const;
const workspaceEntity = z.enum(WORKSPACE_READ_ENTITIES);
const workspaceReadMode = z.enum(["count", "list", "by_project", "by_target", "flow"]);

export const WorkspaceReadInputSchema = z.object({
  entities: z.array(workspaceEntity).min(1).max(6),
  scope: z.enum(["workspace", "personal", "project", "owned", "shared", "joined"]).default("workspace"),
  projectName: z.string().trim().min(1).max(120).optional(),
  mode: workspaceReadMode.default("list"),
  includeArchived: z.boolean().default(false),
  status: z.enum(["all", "open", "todo", "in_progress", "done", "archived", "active", "pending_far", "scheduled", "snoozed", "sent", "cancelled"]).optional(),
  target: z.enum(["task", "note"]).optional(),
  includeReminderCounts: z.boolean().default(false),
  withReminders: z.boolean().optional(),
  title: z.string().trim().min(1).max(200).optional(),
  dateField: z.enum(["created", "due", "completed", "reminder"]).optional(),
  schedule: z.enum(["today", "tomorrow", "upcoming", "overdue"]).optional(),
  from: z.iso.date().optional(),
  through: z.iso.date().optional(),
  offset: z.number().int().min(0).max(10_000).default(0),
  limit: z.number().int().min(1).max(20).default(12),
}).superRefine(({ from, through, entities, mode }, ctx) => {
  if (from && through && from > through) {
    ctx.addIssue({ code: "custom", message: "The date range must start on or before its end.", path: ["through"] });
  }
  if (mode === "by_target" && !entities.includes("reminders")) {
    ctx.addIssue({ code: "custom", message: "Use by_target for reminders attached to tasks and notes.", path: ["entities"] });
  }
});
export type WorkspaceReadInput = z.infer<typeof WorkspaceReadInputSchema>;

const workspaceRow = z.object({
  key: z.string(),
  title: z.string(),
  status: z.string().nullable(),
  project: z.string().nullable(),
  target: z.enum(["task", "note"]).nullable(),
  at: z.number().int().nullable(),
  reminderCount: z.number().int().nonnegative().nullable(),
});

export const WorkspaceReadResultSchema = z.object({
  kind: z.literal("workspace.read"),
  mode: workspaceReadMode,
  scopeLabel: z.string(),
  timezone: z.string(),
  query: WorkspaceReadInputSchema,
  scopeProjectId: z.string().optional(),
  sections: z.array(z.object({
    entity: workspaceEntity,
    total: z.number().int().nonnegative(),
    rows: z.array(workspaceRow).max(20),
    groups: z.array(z.object({ key: z.string(), label: z.string(), count: z.number().int().nonnegative() })).max(20),
    hasMore: z.boolean(),
  })).max(6),
});
export type WorkspaceReadResult = z.infer<typeof WorkspaceReadResultSchema>;
