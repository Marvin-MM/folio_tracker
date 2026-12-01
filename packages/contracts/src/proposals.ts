import { z } from "zod";

export const AGENT_PROPOSAL_STATUSES = [
  "pending",
  "executed",
  "rejected",
  "expired",
  "undone",
] as const;

export const AgentProposalStatusSchema = z.enum(AGENT_PROPOSAL_STATUSES);
export type AgentProposalStatus = z.infer<typeof AgentProposalStatusSchema>;

export const FORBIDDEN_AGENT_ACTIONS = [
  "deleteAccount",
  "deleteProject",
  "updateOperationVisibility:public",
  "manageAdminSettings",
] as const;

export const CreateTaskProposalSchema = z.object({
  proposalType: z.literal("task.create"),
  title: z.string().trim().min(1).max(300),
  description: z.string().max(4000).nullable().optional(),
  projectId: z.string().min(1).nullable().optional(),
  priority: z.enum(["none", "low", "medium", "high"]).default("none"),
  dueAtUtcMs: z.number().int().positive().nullable().optional(),
  remindAtUtcMs: z.number().int().positive().nullable().optional(),
});

export const UpdateTaskProposalSchema = z.object({
  proposalType: z.literal("task.update"),
  taskId: z.string().min(1),
  title: z.string().trim().min(1).max(300).optional(),
  description: z.string().max(4000).nullable().optional(),
  status: z.enum(["todo", "in_progress", "done", "archived"]).optional(),
  priority: z.enum(["none", "low", "medium", "high"]).optional(),
  dueAtUtcMs: z.number().int().positive().nullable().optional(),
});

export const CreateNoteProposalSchema = z.object({
  proposalType: z.literal("note.create"),
  title: z.string().trim().min(1).max(300),
  content: z.string().max(50_000).default(""),
  projectId: z.string().min(1).nullable().optional(),
  remindAtUtcMs: z.number().int().positive().nullable().optional(),
});

export const UpdateNoteProposalSchema = z.object({
  proposalType: z.literal("note.update"),
  noteId: z.string().min(1),
  title: z.string().trim().min(1).max(300).optional(),
  content: z.string().max(50_000).optional(),
});

export const ScheduleReminderProposalSchema = z.object({
  proposalType: z.literal("reminder.schedule"),
  targetType: z.enum(["task", "note"]),
  targetId: z.string().min(1),
  remindAtUtcMs: z.number().int().positive(),
  timezone: z.string().min(1).max(100),
});

export const LogHabitProposalSchema = z.object({
  proposalType: z.literal("habit.log"),
  habitId: z.string().min(1),
  dateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  status: z.enum(["done", "missed", "skipped"]),
  missReason: z.string().max(64).nullable().optional(),
});

export const CreateOperationDraftProposalSchema = z.object({
  proposalType: z.literal("operation.create_draft"),
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().min(1).max(600),
  domain: z.enum([
    "tech",
    "cooking",
    "fitness",
    "study",
    "diy",
    "travel",
    "finance",
    "creative",
    "general",
  ]),
  visibility: z.literal("private").default("private"),
  steps: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(160),
        body: z.string().max(4000).default(""),
      })
    )
    .min(1)
    .max(50),
});

export const AgentProposalPayloadSchema = z.discriminatedUnion("proposalType", [
  CreateTaskProposalSchema,
  UpdateTaskProposalSchema,
  CreateNoteProposalSchema,
  UpdateNoteProposalSchema,
  ScheduleReminderProposalSchema,
  LogHabitProposalSchema,
  CreateOperationDraftProposalSchema,
]);

export type AgentProposalPayload = z.infer<typeof AgentProposalPayloadSchema>;
export type AgentProposalType = AgentProposalPayload["proposalType"];
