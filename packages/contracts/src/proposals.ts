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

export const PROPOSAL_OPERATION_DOMAINS = [
  "general",
  "tech",
  "cooking",
  "fitness",
  "diy",
  "business",
  "study",
] as const;

export const PROPOSAL_OPERATION_DIFFICULTIES = [
  "beginner",
  "intermediate",
  "advanced",
] as const;

export const PROPOSAL_HABIT_CADENCES = [
  "daily",
  "specific_days",
  "weekly_target",
] as const;

export const HABIT_CHECKIN_PROPOSAL_STATUSES = [
  "done",
  "missed",
  "skipped",
  "remind_later",
] as const;
export type HabitCheckInProposalStatus =
  (typeof HABIT_CHECKIN_PROPOSAL_STATUSES)[number];

export const TaskActionItemSchema = z.object({
  id: z.string().min(1).max(64),
  kind: z.enum([
    "create",
    "update",
    "complete",
    "reschedule",
    "attach_reminder",
  ]),
  selected: z.boolean().default(true),
  taskId: z.string().min(1).nullable().optional(),
  title: z.string().trim().min(1).max(300),
  description: z.string().max(4000).nullable().optional(),
  projectId: z.string().min(1).nullable().optional(),
  projectName: z.string().max(120).nullable().optional(),
  status: z.enum(["todo", "in_progress", "done", "archived"]).optional(),
  priority: z.enum(["none", "low", "medium", "high"]).default("none"),
  dueAtUtcMs: z.number().int().positive().nullable().optional(),
  remindAtUtcMs: z.number().int().positive().nullable().optional(),
  timezone: z.string().min(1).max(100).optional(),
});
export type TaskActionItem = z.infer<typeof TaskActionItemSchema>;

export const TaskActionsProposalSchema = z.object({
  proposalType: z.literal("task.actions"),
  timezone: z.string().min(1).max(100).default("UTC"),
  actions: z.array(TaskActionItemSchema).min(1).max(20),
});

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
  tags: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
  projectId: z.string().min(1).nullable().optional(),
  projectName: z.string().max(120).nullable().optional(),
  remindAtUtcMs: z.number().int().positive().nullable().optional(),
  timezone: z.string().min(1).max(100).optional(),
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
  note: z.string().max(500).nullable().optional(),
  missReason: z.string().max(64).nullable().optional(),
});

export const HabitCheckInEntrySchema = z.object({
  habitId: z.string().min(1),
  habitTitle: z.string().trim().min(1).max(160),
  status: z.enum(HABIT_CHECKIN_PROPOSAL_STATUSES),
  note: z.string().max(500).nullable().optional(),
  missReason: z.string().max(64).nullable().optional(),
  remindAtUtcMs: z.number().int().positive().nullable().optional(),
  reasoning: z.string().max(240).nullable().optional(),
});
export type HabitCheckInEntry = z.infer<typeof HabitCheckInEntrySchema>;

export const HabitCheckInProposalSchema = z.object({
  proposalType: z.literal("habit.check_in"),
  dateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  timezone: z.string().min(1).max(100).default("UTC"),
  entries: z.array(HabitCheckInEntrySchema).min(1).max(30),
});
export type HabitCheckInProposal = z.infer<typeof HabitCheckInProposalSchema>;

export const HabitRolloverKeepItemSchema = z.object({
  habitId: z.string().min(1),
  title: z.string().trim().min(1).max(160),
  cadence: z.enum(PROPOSAL_HABIT_CADENCES),
});

export const HabitRolloverAddItemSchema = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().max(500).nullable().optional(),
  cadence: z.enum(PROPOSAL_HABIT_CADENCES).default("daily"),
  scheduledDays: z.array(z.number().int().min(0).max(6)).nullable().optional(),
  preferredTime: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .nullable()
    .optional(),
});

export const HabitRolloverArchiveItemSchema = z.object({
  habitId: z.string().min(1),
  title: z.string().trim().min(1).max(160),
});

export const HabitMonthRolloverProposalSchema = z.object({
  proposalType: z.literal("habit.month_rollover"),
  sourceYearMonth: z.string().regex(/^\d{4}-\d{2}$/),
  targetYearMonth: z.string().regex(/^\d{4}-\d{2}$/),
  keep: z.array(HabitRolloverKeepItemSchema).max(60).default([]),
  add: z.array(HabitRolloverAddItemSchema).max(30).default([]),
  archive: z.array(HabitRolloverArchiveItemSchema).max(60).default([]),
  unmatchedWarnings: z.array(z.string().min(1).max(160)).max(20).default([]),
});
export type HabitMonthRolloverProposal = z.infer<
  typeof HabitMonthRolloverProposalSchema
>;

export const OperationDraftVariableSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  label: z.string().trim().min(1).max(80),
  type: z.enum(["text", "number", "select", "secret"]).default("text"),
  required: z.boolean().default(false),
  defaultValue: z.string().max(240).nullable().optional(),
  options: z.array(z.string().min(1).max(120)).max(30).optional(),
  placeholder: z.string().max(160).nullable().optional(),
});

export const OperationDraftStepSchema = z.object({
  title: z.string().trim().min(1).max(200),
  bodyMarkdown: z.string().max(12_000).default(""),
  type: z.enum(["action", "command", "decision", "caution"]).default("action"),
  codeBlock: z
    .object({
      language: z.string().trim().min(1).max(32).default("bash"),
      content: z.string().max(8_000),
    })
    .nullable()
    .optional(),
  timerSeconds: z.number().int().min(1).max(86_400).nullable().optional(),
  verificationCue: z.string().max(500).nullable().optional(),
  rollbackHint: z.string().max(1_000).nullable().optional(),
  branchHint: z.string().max(500).nullable().optional(),
});

export const OperationDraftSecretFindingSchema = z.object({
  field: z.string().max(120),
  ruleId: z.string().max(80),
  label: z.string().max(160),
  snippet: z.string().max(160),
});

export const OperationDraftCitationSchema = z.object({
  title: z.string().trim().min(1).max(200),
  url: z.string().url().max(600),
});

export const CreateOperationDraftProposalSchema = z.object({
  proposalType: z.literal("operation.create_draft"),
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().min(1).max(400),
  domain: z.enum(PROPOSAL_OPERATION_DOMAINS).default("general"),
  difficulty: z
    .enum(PROPOSAL_OPERATION_DIFFICULTIES)
    .nullable()
    .optional(),
  estimatedMinutes: z.number().int().min(1).max(10_080).nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(8).default([]),
  prerequisites: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(200),
        detail: z.string().max(400).nullable().optional(),
      })
    )
    .max(50)
    .default([]),
  variables: z.array(OperationDraftVariableSchema).max(30).default([]),
  visibility: z.literal("private").default("private"),
  steps: z.array(OperationDraftStepSchema).min(1).max(50),
  secretScanFindings: z
    .array(OperationDraftSecretFindingSchema)
    .max(50)
    .default([]),
  citations: z.array(OperationDraftCitationSchema).max(12).default([]),
});
export type CreateOperationDraftProposal = z.infer<
  typeof CreateOperationDraftProposalSchema
>;

export const AgentProposalPayloadSchema = z.discriminatedUnion("proposalType", [
  TaskActionsProposalSchema,
  CreateTaskProposalSchema,
  UpdateTaskProposalSchema,
  CreateNoteProposalSchema,
  UpdateNoteProposalSchema,
  ScheduleReminderProposalSchema,
  LogHabitProposalSchema,
  HabitCheckInProposalSchema,
  HabitMonthRolloverProposalSchema,
  CreateOperationDraftProposalSchema,
]);

export type AgentProposalPayload = z.infer<typeof AgentProposalPayloadSchema>;
export type AgentProposalType = AgentProposalPayload["proposalType"];

export const ProposalToolOutputSchema = z.object({
  proposalId: z.string().min(1),
  threadId: z.string().min(1),
  proposalType: z.string().min(1),
  summary: z.string().min(1),
  status: AgentProposalStatusSchema,
  expiresAtMs: z.number().int().positive(),
  payload: AgentProposalPayloadSchema,
});
export type ProposalToolOutput = z.infer<typeof ProposalToolOutputSchema>;
