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
export const MAX_AGENT_HABIT_NOTE_LENGTH = 280;
export type HabitCheckInProposalStatus =
  (typeof HABIT_CHECKIN_PROPOSAL_STATUSES)[number];

export const TaskActionNoteSchema = z.object({
  title: z.string().trim().min(1).max(300),
  content: z.string().max(50_000).default(""),
  remindAtUtcMs: z.number().int().positive().nullable().optional(),
});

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
  includeTask: z.boolean().optional(),
  taskId: z.string().min(1).nullable().optional(),
  taskTitle: z.string().trim().min(1).max(300).optional(),
  expectedUpdatedAt: z.number().int().positive().optional(),
  title: z.string().trim().min(1).max(300),
  description: z.string().max(4000).nullable().optional(),
  projectId: z.string().min(1).nullable().optional(),
  projectName: z.string().max(120).nullable().optional(),
  assigneeId: z.string().min(1).max(128).nullable().optional(),
  assigneeName: z.string().max(160).nullable().optional(),
  note: TaskActionNoteSchema.optional(),
  status: z.enum(["todo", "in_progress", "done", "archived"]).optional(),
  priority: z.enum(["none", "low", "medium", "high"]).optional(),
  dueAtUtcMs: z.number().int().positive().nullable().optional(),
  remindAtUtcMs: z.number().int().positive().nullable().optional(),
  timezone: z.string().min(1).max(100).optional(),
});
export type TaskActionItem = z.infer<typeof TaskActionItemSchema>;

export const TaskActionsProposalSchema = z.object({
  proposalType: z.literal("task.actions"),
  timezone: z.string().min(1).max(100).default("UTC"),
  actions: z.array(TaskActionItemSchema).min(1).max(20).refine(
    (actions) => new Set(actions.map((action) => action.id)).size === actions.length,
    "Task actions must have distinct IDs.",
  ),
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
  noteTitle: z.string().min(1).max(300).optional(),
  expectedUpdatedAt: z.number().int().positive().optional(),
  append: z.string().trim().min(1).max(30000).optional(),
  title: z.string().trim().min(1).max(300).optional(),
  content: z.string().max(50_000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
  projectId: z.string().min(1).nullable().optional(),
  projectName: z.string().max(120).nullable().optional(),
  isPinned: z.boolean().optional(),
});

export const ScheduleReminderProposalSchema = z.object({
  proposalType: z.literal("reminder.schedule"),
  targetType: z.enum(["task", "note"]),
  targetId: z.string().min(1),
  targetTitle: z.string().trim().min(1).max(300).optional(),
  remindAtUtcMs: z.number().int().positive(),
  timezone: z.string().min(1).max(100),
});

export const RescheduleReminderProposalSchema = z.object({
  proposalType: z.literal("reminder.reschedule"),
  reminderId: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  targetType: z.enum(["task", "note"]),
  targetTitle: z.string().trim().min(1).max(300),
  remindAtUtcMs: z.number().int().positive(),
  timezone: z.string().min(1).max(100),
});
export type RescheduleReminderProposal = z.infer<typeof RescheduleReminderProposalSchema>;

export const CancelReminderProposalSchema = z.object({
  proposalType: z.literal("reminder.cancel"),
  reminderId: z.string().min(1).max(128),
  expectedVersion: z.number().int().positive(),
  targetType: z.enum(["task", "note"]),
  targetTitle: z.string().trim().min(1).max(300),
  previousRemindAtUtcMs: z.number().int().positive().optional(),
});
export type CancelReminderProposal = z.infer<typeof CancelReminderProposalSchema>;

export const PROPOSAL_HABIT_ENERGY_NEEDS = ["low", "medium", "high"] as const;
export const PROPOSAL_HABIT_PLACES = ["home", "commute", "work", "anywhere"] as const;

export const CreateHabitProposalSchema = z.object({
  proposalType: z.literal("habit.create"),
  title: z.string().trim().min(1).max(160),
  description: z.string().max(500).nullable().optional(),
  category: z.string().trim().max(80).nullable().optional(),
  cadenceType: z.enum(PROPOSAL_HABIT_CADENCES).default("daily"),
  scheduledDays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  weeklyTargetCount: z.number().int().min(1).max(7).nullable().optional(),
  preferredTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
  energyNeed: z.enum(PROPOSAL_HABIT_ENERGY_NEEDS).optional(),
  place: z.enum(PROPOSAL_HABIT_PLACES).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).default([]),
  linkedProjectId: z.string().min(1).max(128).nullable().optional(),
  linkedProjectName: z.string().max(120).nullable().optional(),
  autoSyncDailyTask: z.boolean().optional(),
  targetYearMonth: z.string().regex(/^\d{4}-\d{2}$/).optional(),
});
export type CreateHabitProposal = z.infer<typeof CreateHabitProposalSchema>;

export const UpdateHabitProposalSchema = z.object({
  proposalType: z.literal("habit.update"),
  habitId: z.string().min(1).max(128),
  habitTitle: z.string().trim().min(1).max(160),
  expectedUpdatedAt: z.number().int().positive(),
  title: z.string().trim().min(1).max(160).optional(),
  description: z.string().max(500).nullable().optional(),
  category: z.string().trim().max(80).nullable().optional(),
  cadenceType: z.enum(PROPOSAL_HABIT_CADENCES).optional(),
  scheduledDays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  weeklyTargetCount: z.number().int().min(1).max(7).nullable().optional(),
  preferredTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
  energyNeed: z.enum(PROPOSAL_HABIT_ENERGY_NEEDS).optional(),
  place: z.enum(PROPOSAL_HABIT_PLACES).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(12).optional(),
  linkedProjectId: z.string().min(1).max(128).nullable().optional(),
  linkedProjectName: z.string().max(120).nullable().optional(),
  autoSyncDailyTask: z.boolean().optional(),
  isArchived: z.boolean().optional(),
});
export type UpdateHabitProposal = z.infer<typeof UpdateHabitProposalSchema>;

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
  note: z.string().max(MAX_AGENT_HABIT_NOTE_LENGTH).nullable().optional(),
  missReason: z.string().max(64).nullable().optional(),
  remindAtUtcMs: z.number().int().positive().nullable().optional(),
  reasoning: z.string().max(240).nullable().optional(),
});
export type HabitCheckInEntry = z.infer<typeof HabitCheckInEntrySchema>;

export const HabitCheckInProposalSchema = z.object({
  proposalType: z.literal("habit.check_in"),
  dateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  timezone: z.string().min(1).max(100).default("UTC"),
  entries: z.array(HabitCheckInEntrySchema).min(1).max(30).refine(
    (entries) => new Set(entries.map(({ habitId }) => habitId)).size === entries.length,
    "Choose one check-in status per habit.",
  ),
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

const Step = OperationDraftStepSchema.shape;
const OperationStepPatchSchema = z.object({
  title: Step.title.optional(),
  bodyMarkdown: Step.bodyMarkdown.unwrap().optional(),
  type: Step.type.unwrap().optional(),
  codeBlock: Step.codeBlock,
  timerSeconds: Step.timerSeconds,
  verificationCue: Step.verificationCue,
  rollbackHint: Step.rollbackHint,
  branchHint: Step.branchHint,
});

const OperationStepKey = z.string().min(1).max(128);
export const OperationStepChangeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("update"), stepKey: OperationStepKey, patch: OperationStepPatchSchema }),
  z.object({ kind: z.literal("add"), afterStepKey: OperationStepKey.nullish(), step: OperationDraftStepSchema }),
  z.object({ kind: z.literal("move"), stepKey: OperationStepKey, afterStepKey: OperationStepKey.nullish() }),
  z.object({ kind: z.literal("remove"), stepKey: OperationStepKey }),
]);

export const OperationMetadataPatchSchema = z.object({
  title: CreateOperationDraftProposalSchema.shape.title.optional(),
  summary: CreateOperationDraftProposalSchema.shape.summary.optional(),
  domain: CreateOperationDraftProposalSchema.shape.domain.unwrap().optional(),
  difficulty: CreateOperationDraftProposalSchema.shape.difficulty,
  estimatedMinutes: CreateOperationDraftProposalSchema.shape.estimatedMinutes,
  tags: CreateOperationDraftProposalSchema.shape.tags.unwrap().optional(),
  prerequisites: CreateOperationDraftProposalSchema.shape.prerequisites.unwrap().optional(),
  variables: CreateOperationDraftProposalSchema.shape.variables.unwrap().optional(),
});
export type OperationMetadataPatch = z.infer<typeof OperationMetadataPatchSchema>;

export const ReviseOperationDraftProposalSchema = z.object({
  proposalType: z.literal("operation.revise_draft"),
  operationId: z.string().min(1).max(128),
  operationTitle: z.string().min(1).max(160),
  expectedEditVersion: z.number().int().positive(),
  saveAsCopy: z.boolean(),
  metadata: OperationMetadataPatchSchema.optional(),
  changes: z.array(OperationStepChangeSchema).max(20).default([]),
  secretScanFindings: z.array(OperationDraftSecretFindingSchema).max(50).optional(),
});
export type ReviseOperationDraftProposal = z.infer<typeof ReviseOperationDraftProposalSchema>;

export const CreateProjectProposalSchema = z.object({
  proposalType: z.literal("project.create"),
  name: z.string().trim().min(1).max(120),
  description: z.string().max(2000).nullable().optional(),
});

export const UpdateProjectProposalSchema = z.object({
  proposalType: z.literal("project.update"),
  projectId: z.string().min(1).max(128),
  projectName: z.string().min(1).max(120),
  expectedUpdatedAt: z.number().int().positive(),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(2000).nullable().optional(),
});

const BundleKeySchema = z.string().regex(/^[a-zA-Z0-9_-]{1,48}$/);
const BundleProjectFields = z.object({
  projectId: z.string().min(1).max(128).nullable().optional(),
  projectRef: BundleKeySchema.describe("The id of an earlier project.create change when this item belongs to a newly created project. Omit both projectId and projectRef for standalone/personal items.").optional(),
});
const BundleTaskFields = TaskActionItemSchema.pick({
  description: true, assigneeId: true, status: true, priority: true, dueAtUtcMs: true, remindAtUtcMs: true,
}).extend({
  assigneeId: TaskActionItemSchema.shape.assigneeId.describe('Use "self" for assignment to the requester, or an existing verified project member ID.'),
});
const bundleCommon = { id: BundleKeySchema };
const bundleProjectCreate = CreateProjectProposalSchema.omit({ proposalType: true }).extend({
  ...bundleCommon, kind: z.literal("project.create"),
});
const bundleProjectUpdate = UpdateProjectProposalSchema.pick({ projectId: true, name: true, description: true }).extend({
  ...bundleCommon, kind: z.literal("project.update"),
});
const bundleTaskCreate = BundleTaskFields.extend(BundleProjectFields.shape).extend({
  ...bundleCommon, kind: z.literal("task.create"), title: TaskActionItemSchema.shape.title,
});
const bundleTaskUpdate = BundleTaskFields.extend(BundleProjectFields.shape).extend({
  ...bundleCommon, kind: z.literal("task.update"),
  taskId: z.string().min(1).max(128),
  title: TaskActionItemSchema.shape.title.optional(),
});
const bundleNoteCreate = CreateNoteProposalSchema.pick({ title: true, content: true, tags: true, remindAtUtcMs: true })
  .extend(BundleProjectFields.shape).extend({
    ...bundleCommon, kind: z.literal("note.create"),
    content: CreateNoteProposalSchema.shape.content.describe("Include the note text supplied or requested by the user."),
  });
const bundleNoteUpdate = UpdateNoteProposalSchema.pick({ noteId: true, title: true, append: true, content: true, tags: true })
  .extend(BundleProjectFields.shape).extend({
    ...bundleCommon, kind: z.literal("note.update"),
  });
const bundleReminder = ScheduleReminderProposalSchema.pick({ targetType: true, remindAtUtcMs: true }).extend({
  ...bundleCommon, kind: z.literal("reminder.schedule"),
  targetId: z.string().min(1).max(128).optional(),
  targetRef: BundleKeySchema.describe("The id of an earlier task.create or note.create change targeted by this reminder.").optional(),
});
const bundleReminderReschedule = z.object({
  ...bundleCommon,
  kind: z.literal("reminder.reschedule"),
  reminderId: z.string().min(1).max(128),
  remindAtUtcMs: z.number().int().positive(),
});
const bundleReminderCancel = z.object({
  ...bundleCommon,
  kind: z.literal("reminder.cancel"),
  reminderId: z.string().min(1).max(128),
});
const bundleHabitCreate = CreateHabitProposalSchema.omit({ proposalType: true, linkedProjectName: true }).extend({
  ...bundleCommon,
  kind: z.literal("habit.create"),
  linkedProjectRef: BundleKeySchema.optional(),
});
const bundleHabitUpdate = UpdateHabitProposalSchema.omit({
  proposalType: true, habitTitle: true, expectedUpdatedAt: true, linkedProjectName: true,
}).extend({
  ...bundleCommon,
  kind: z.literal("habit.update"),
  linkedProjectRef: BundleKeySchema.optional(),
});
const bundleHabitCheckIn = z.object({
  ...bundleCommon,
  kind: z.literal("habit.check_in"),
  dateKey: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  entries: z.array(z.object({
    habitId: z.string().min(1).optional(),
    habitRef: BundleKeySchema.optional(),
    habitTitle: z.string().trim().min(1).max(160).optional(),
    status: z.enum(HABIT_CHECKIN_PROPOSAL_STATUSES),
    note: z.string().max(MAX_AGENT_HABIT_NOTE_LENGTH).nullable().optional(),
    missReason: z.string().max(64).nullable().optional(),
    remindAtUtcMs: z.number().int().positive().nullable().optional(),
  })).min(1).max(30),
});
const bundleOperationCreate = CreateOperationDraftProposalSchema.omit({
  proposalType: true, visibility: true, secretScanFindings: true,
}).extend({
  ...bundleCommon,
  kind: z.literal("operation.create_draft"),
});
const bundleOperationRevise = z.object({
  ...bundleCommon,
  kind: z.literal("operation.revise_draft"),
  operationId: z.string().min(1).max(128),
  expectedEditVersion: z.number().int().positive().optional(),
  metadata: OperationMetadataPatchSchema.optional(),
  changes: z.array(OperationStepChangeSchema).max(20).default([]),
});

export const WorkspaceBundleInputSchema = z.object({
  changes: z.array(z.discriminatedUnion("kind", [
    bundleProjectCreate,
    bundleProjectUpdate,
    bundleTaskCreate,
    bundleTaskUpdate,
    bundleNoteCreate,
    bundleNoteUpdate,
    bundleReminder,
    bundleReminderReschedule,
    bundleReminderCancel,
    bundleHabitCreate,
    bundleHabitUpdate,
    bundleHabitCheckIn,
    bundleOperationCreate,
    bundleOperationRevise,
  ])).min(1).max(24),
});

export const WorkspaceCreateBundleInputSchema = WorkspaceBundleInputSchema;

const bundleProjectLabel = { projectName: z.string().min(1).max(120).optional() };
const bundleAssigneeLabel = { assigneeName: z.string().min(1).max(160).optional() };
const bundleRevision = { expectedUpdatedAt: z.number().int().positive() };
const WorkspaceBundleChangeSchema = z.discriminatedUnion("kind", [
  bundleProjectCreate,
  bundleProjectUpdate.extend({ ...bundleRevision, projectName: UpdateProjectProposalSchema.shape.projectName }),
  bundleTaskCreate.extend({ ...bundleProjectLabel, ...bundleAssigneeLabel }),
  bundleTaskUpdate.extend({
    ...bundleRevision, ...bundleProjectLabel, ...bundleAssigneeLabel,
    taskTitle: TaskActionItemSchema.shape.title,
  }),
  bundleNoteCreate.extend(bundleProjectLabel),
  bundleNoteUpdate.extend({ ...bundleRevision, ...bundleProjectLabel, noteTitle: CreateNoteProposalSchema.shape.title }),
  bundleReminder.extend({ targetTitle: z.string().trim().min(1).max(300) }),
  bundleReminderReschedule.extend({
    expectedVersion: z.number().int().positive(),
    targetType: z.enum(["task", "note"]),
    targetTitle: z.string().trim().min(1).max(300),
  }),
  bundleReminderCancel.extend({
    expectedVersion: z.number().int().positive(),
    targetType: z.enum(["task", "note"]),
    targetTitle: z.string().trim().min(1).max(300),
    previousRemindAtUtcMs: z.number().int().positive().optional(),
  }),
  bundleHabitCreate.extend({ linkedProjectName: z.string().max(120).nullable().optional() }),
  bundleHabitUpdate.extend({
    ...bundleRevision,
    habitTitle: z.string().trim().min(1).max(160),
    linkedProjectName: z.string().max(120).nullable().optional(),
  }),
  bundleHabitCheckIn,
  bundleOperationCreate.extend({
    visibility: z.literal("private").default("private"),
    secretScanFindings: z.array(OperationDraftSecretFindingSchema).max(50).default([]),
  }),
  bundleOperationRevise.extend({
    operationTitle: z.string().min(1).max(160),
    expectedEditVersion: z.number().int().positive(),
    saveAsCopy: z.boolean(),
    secretScanFindings: z.array(OperationDraftSecretFindingSchema).max(50).optional(),
  }),
]);

export const WorkspaceBundleProposalSchema = z.object({
  proposalType: z.literal("workspace.bundle"),
  timezone: z.string().min(1).max(100),
  changes: z.array(WorkspaceBundleChangeSchema).min(1).max(24),
});
export type WorkspaceBundleProposal = z.infer<typeof WorkspaceBundleProposalSchema>;
export type WorkspaceBundleChange = WorkspaceBundleProposal["changes"][number];
export type WorkspaceBundleInput = z.infer<typeof WorkspaceBundleInputSchema>;
export const WorkspaceBundleCorrectionSchema = z.object({
  kind: z.literal("workspace.bundle_correction"),
  message: z.string().min(1).max(400),
  nextStep: z.string().min(1).max(180),
});

export const AgentProposalPayloadSchema = z.discriminatedUnion("proposalType", [
  TaskActionsProposalSchema,
  CreateTaskProposalSchema,
  UpdateTaskProposalSchema,
  CreateNoteProposalSchema,
  UpdateNoteProposalSchema,
  ScheduleReminderProposalSchema,
  RescheduleReminderProposalSchema,
  CancelReminderProposalSchema,
  CreateHabitProposalSchema,
  UpdateHabitProposalSchema,
  LogHabitProposalSchema,
  HabitCheckInProposalSchema,
  HabitMonthRolloverProposalSchema,
  CreateOperationDraftProposalSchema,
  ReviseOperationDraftProposalSchema,
  CreateProjectProposalSchema,
  UpdateProjectProposalSchema,
  WorkspaceBundleProposalSchema,
]);

export type AgentProposalPayload = z.infer<typeof AgentProposalPayloadSchema>;
export type AgentProposalType = AgentProposalPayload["proposalType"];

export const AGENT_AFFECTED_DOMAINS = [
  "tasks",
  "today",
  "notes",
  "reminders",
  "habits",
  "operations",
  "projects",
  "sidebar",
  "notifications",
] as const;

export const AgentAffectedDomainSchema = z.enum(AGENT_AFFECTED_DOMAINS);
export type AgentAffectedDomain = z.infer<typeof AgentAffectedDomainSchema>;

export const AffectedEntityRefSchema = z.object({
  entityType: z.enum(["project", "task", "note", "reminder", "habit", "operation"]),
  id: z.string().min(1),
  title: z.string().min(1).max(300).optional(),
  action: z.enum(["created", "updated", "cancelled", "logged"]).default("updated"),
});
export type AffectedEntityRef = z.infer<typeof AffectedEntityRefSchema>;

export const ExecuteProposalResponseSchema = z.object({
  proposalId: z.string().min(1),
  actionLogId: z.string().min(1),
  status: z.literal("executed"),
  summary: z.string().min(1),
  affectedDomains: z.array(AgentAffectedDomainSchema),
  createdEntityUrl: z.string().min(1).max(300).optional(),
  affectedEntities: z.array(AffectedEntityRefSchema).max(40).optional(),
  undoExpiresAtMs: z.number().int().positive(),
});
export type ExecuteProposalResponse = z.infer<
  typeof ExecuteProposalResponseSchema
>;

export const ProposalToolOutputSchema = z.object({
  proposalId: z.string().min(1),
  threadId: z.string().min(1),
  proposalType: z.string().min(1),
  summary: z.string().min(1),
  status: AgentProposalStatusSchema,
  expiresAtMs: z.number().int().positive(),
  execution: ExecuteProposalResponseSchema.optional(),
  reviewReason: z.string().max(240).optional(),
  /** Server-enforced risk tier: A = auto-allowed in Auto Mode, B = always reviewed. */
  riskTier: z.enum(["A", "B"]).optional(),
  payload: AgentProposalPayloadSchema,
});
export type ProposalToolOutput = z.infer<typeof ProposalToolOutputSchema>;
