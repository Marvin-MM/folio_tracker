import { and, eq } from "drizzle-orm";
import type {
  AgentAffectedDomain,
  AgentProposalPayload,
  HabitCheckInProposal,
  HabitMonthRolloverProposal,
} from "@repo/contracts";
import { db, type AppDatabase } from "@repo/db";
import {
  habitLogs,
  habits,
  notes,
  projectMembers,
  projects,
  reminders,
  tasks,
  type HabitLogStatus,
} from "@repo/db/schema";
import {
  scanOperationForSecrets,
  type OperationPrerequisite,
  type OperationStep,
  type OperationVariable,
} from "@repo/core/domain/operations";
import {
  HabitService,
  habitService as defaultHabitService,
} from "@repo/core/services/habit-service";
import {
  NoteService,
  noteService as defaultNoteService,
} from "@repo/core/services/note-service";
import {
  OperationService,
  operationService as defaultOperationService,
} from "@repo/core/services/operation-service";
import {
  ReminderService,
  reminderService as defaultReminderService,
} from "@repo/core/services/reminder-service";
import {
  TaskService,
  taskService as defaultTaskService,
} from "@repo/core/services/task-service";
import {
  DrizzleTaskRepository,
  type TaskRepository,
} from "@repo/core/dal/task-repository";
import {
  DrizzleWorkspaceRepository,
  type WorkspaceRepository,
} from "@repo/core/dal/workspace-repository";
import type {
  EntityToIndex,
  WorkspaceExecutionResult,
  WorkspaceGatewayPort,
  WorkspaceUndoResult,
} from "../../../application/ports/outbound/workspace-gateway-port";
import {
  AgentForbiddenError,
  AgentValidationError,
} from "../../../domain/errors/agent-errors";

export interface WorkspaceAcidAdapterDeps {
  readonly database?: AppDatabase;
  readonly taskService?: TaskService;
  readonly noteService?: NoteService;
  readonly reminderService?: ReminderService;
  readonly habitService?: HabitService;
  readonly operationService?: OperationService;
}

function generateStepPosition(index: number): string {
  return `a${String(index).padStart(4, "0")}`;
}

export class WorkspaceAcidAdapter implements WorkspaceGatewayPort {
  readonly database: AppDatabase;
  readonly taskService: TaskService;
  readonly noteService: NoteService;
  readonly reminderService: ReminderService;
  readonly habitService: HabitService;
  readonly operationService: OperationService;
  readonly taskRepo: TaskRepository;
  readonly workspaceRepo: WorkspaceRepository;

  constructor(deps: WorkspaceAcidAdapterDeps = {}) {
    this.database = deps.database ?? db;
    this.taskService = deps.taskService ?? defaultTaskService;
    this.noteService = deps.noteService ?? defaultNoteService;
    this.reminderService = deps.reminderService ?? defaultReminderService;
    this.habitService = deps.habitService ?? defaultHabitService;
    this.operationService = deps.operationService ?? defaultOperationService;
    this.taskRepo = new DrizzleTaskRepository(this.database);
    this.workspaceRepo = new DrizzleWorkspaceRepository(this.database);
  }

  /**
   * Verifies `userId` holds editor/owner membership in `projectId` before
   * persisting a proposal or mutating a project-scoped entity.
   */
  async assertCanWriteProject(
    userId: string,
    projectId: string
  ): Promise<{ id: string; name: string }> {
    const [proj] = await this.database
      .select({ id: projects.id, name: projects.name, ownerId: projects.ownerId })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);

    if (!proj) {
      throw new AgentForbiddenError("Project not found or access denied.");
    }

    if (proj.ownerId === userId) {
      return { id: proj.id, name: proj.name };
    }

    const [membership] = await this.database
      .select({ role: projectMembers.role })
      .from(projectMembers)
      .where(
        and(
          eq(projectMembers.projectId, projectId),
          eq(projectMembers.userId, userId)
        )
      )
      .limit(1);

    if (
      !membership ||
      (membership.role !== "owner" && membership.role !== "editor")
    ) {
      throw new AgentForbiddenError(
        "You do not have editor permissions for this project."
      );
    }

    return { id: proj.id, name: proj.name };
  }

  async executeProposal(input: {
    userId: string;
    timezone: string;
    payload: AgentProposalPayload;
  }): Promise<WorkspaceExecutionResult> {
    const { userId, timezone, payload } = input;

    switch (payload.proposalType) {
      case "task.actions":
        return this.executeTaskActions(userId, payload.timezone || timezone, payload);
      case "task.create":
        return this.executeTaskActions(userId, timezone, {
          proposalType: "task.actions",
          timezone,
          actions: [
            {
              id: "single-create",
              kind: "create",
              selected: true,
              title: payload.title,
              description: payload.description ?? null,
              projectId: payload.projectId ?? null,
              priority: payload.priority,
              dueAtUtcMs: payload.dueAtUtcMs ?? null,
              remindAtUtcMs: payload.remindAtUtcMs ?? null,
              timezone,
            },
          ],
        });
      case "task.update":
        return this.executeTaskActions(userId, timezone, {
          proposalType: "task.actions",
          timezone,
          actions: [
            {
              id: "single-update",
              kind: "update",
              selected: true,
              taskId: payload.taskId,
              title: payload.title ?? "Updated task",
              description: payload.description,
              status: payload.status,
              priority: payload.priority ?? "none",
              dueAtUtcMs: payload.dueAtUtcMs,
              timezone,
            },
          ],
        });
      case "reminder.schedule":
        return this.executeScheduleReminder(userId, payload);
      case "note.create":
        return this.executeNoteCreate(userId, payload.timezone || timezone, payload);
      case "note.update":
        return this.executeNoteUpdate(userId, payload);
      case "habit.check_in":
        return this.executeHabitCheckIn(userId, payload.timezone || timezone, payload);
      case "habit.log":
        return this.executeHabitCheckIn(userId, timezone, {
          proposalType: "habit.check_in",
          dateKey: payload.dateKey,
          timezone,
          entries: [
            {
              habitId: payload.habitId,
              habitTitle: "Habit",
              status: payload.status,
              note: payload.note ?? null,
              missReason: payload.missReason ?? null,
            },
          ],
        });
      case "habit.month_rollover":
        return this.executeHabitMonthRollover(userId, timezone, payload);
      case "operation.create_draft":
        return this.executeOperationDraft(userId, payload);
      default: {
        const exhaustive: never = payload;
        throw new AgentValidationError(
          `Unsupported proposal type: ${String((exhaustive as { proposalType?: string }).proposalType)}`
        );
      }
    }
  }

  private async executeTaskActions(
    userId: string,
    timezone: string,
    payload: Extract<AgentProposalPayload, { proposalType: "task.actions" }>
  ): Promise<WorkspaceExecutionResult> {
    const selected = payload.actions.filter((a) => a.selected !== false);
    if (selected.length === 0) {
      throw new AgentValidationError("Select at least one task action to apply.");
    }

    const beforeTasks: Record<string, unknown>[] = [];
    const createdTaskIds: string[] = [];
    const createdReminderIds: string[] = [];
    const updatedTaskIds: string[] = [];
    const indexItems: EntityToIndex[] = [];
    const domains = new Set<AgentAffectedDomain>(["tasks", "sidebar"]);

    for (const action of selected) {
      if (action.projectId) {
        await this.assertCanWriteProject(userId, action.projectId);
        domains.add("projects");
      }

      if (action.kind === "create") {
        const created = await this.taskService.createTask(userId, {
          title: action.title,
          description: action.description ?? null,
          projectId: action.projectId ?? null,
          priority: action.priority,
          dueAt: action.dueAtUtcMs ?? null,
          remindAt: action.remindAtUtcMs ?? null,
          timezone: action.timezone || timezone,
        });
        createdTaskIds.push(created.task.id);
        if (created.reminder) {
          createdReminderIds.push(created.reminder.id);
          domains.add("reminders");
        }
        indexItems.push({
          entityType: "task",
          entityId: created.task.id,
          title: created.task.title,
          content: created.task.description ?? "",
        });
        continue;
      }

      if (!action.taskId) {
        throw new AgentValidationError(
          `Action "${action.title}" requires a taskId.`
        );
      }

      const [existing] = await this.database
        .select()
        .from(tasks)
        .where(eq(tasks.id, action.taskId))
        .limit(1);

      if (!existing) {
        throw new AgentForbiddenError("Task not found or access denied.");
      }

      beforeTasks.push({
        id: existing.id,
        title: existing.title,
        description: existing.description,
        status: existing.status,
        priority: existing.priority,
        dueAt: existing.dueAt,
      });

      if (action.kind === "complete") {
        await this.taskService.toggleTaskStatus(userId, existing.id, "done");
        updatedTaskIds.push(existing.id);
        domains.add("reminders");
      } else if (action.kind === "attach_reminder") {
        if (!action.remindAtUtcMs) {
          throw new AgentValidationError("Reminder timestamp is required.");
        }
        const rem = await this.reminderService.attachReminder(userId, {
          taskId: existing.id,
          remindAt: action.remindAtUtcMs,
          timezone: action.timezone || timezone,
        });
        createdReminderIds.push(rem.id);
        domains.add("reminders");
      } else {
        const updated = await this.taskService.updateTask(userId, existing.id, {
          title: action.title,
          ...(action.description !== undefined
            ? { description: action.description }
            : {}),
          ...(action.status !== undefined ? { status: action.status } : {}),
          ...(action.priority !== undefined ? { priority: action.priority } : {}),
          ...(action.dueAtUtcMs !== undefined
            ? { dueAt: action.dueAtUtcMs }
            : {}),
        });
        updatedTaskIds.push(updated.id);
        indexItems.push({
          entityType: "task",
          entityId: updated.id,
          title: updated.title,
          content: updated.description ?? "",
        });
        if (action.remindAtUtcMs) {
          const rem = await this.reminderService.attachReminder(userId, {
            taskId: updated.id,
            remindAt: action.remindAtUtcMs,
            timezone: action.timezone || timezone,
          });
          createdReminderIds.push(rem.id);
          domains.add("reminders");
        }
      }
    }

    return {
      summary: `Applied ${selected.length} task ${selected.length === 1 ? "action" : "actions"}.`,
      affectedDomains: Array.from(domains),
      beforeSnapshot: { tasks: beforeTasks },
      afterSnapshot: {
        createdTaskIds,
        updatedTaskIds,
        createdReminderIds,
      },
      indexItems,
    };
  }

  private async executeScheduleReminder(
    userId: string,
    payload: Extract<AgentProposalPayload, { proposalType: "reminder.schedule" }>
  ): Promise<WorkspaceExecutionResult> {
    const rem = await this.reminderService.attachReminder(userId, {
      entityType: payload.targetType,
      entityId: payload.targetId,
      remindAt: payload.remindAtUtcMs,
      timezone: payload.timezone,
    });
    return {
      summary: "Scheduled reminder.",
      affectedDomains: ["reminders", "tasks", "notes", "sidebar"],
      beforeSnapshot: {},
      afterSnapshot: { createdReminderIds: [rem.id] },
      indexItems: [],
    };
  }

  private async executeNoteCreate(
    userId: string,
    timezone: string,
    payload: Extract<AgentProposalPayload, { proposalType: "note.create" }>
  ): Promise<WorkspaceExecutionResult> {
    const domains = new Set<AgentAffectedDomain>(["notes", "sidebar"]);
    if (payload.projectId) {
      await this.assertCanWriteProject(userId, payload.projectId);
      domains.add("projects");
    }

    const created = await this.noteService.createNote(userId, {
      title: payload.title,
      content: payload.content,
      tags: payload.tags,
      projectId: payload.projectId ?? null,
      remindAt: payload.remindAtUtcMs ?? null,
      timezone: payload.timezone || timezone,
    });

    if (created.reminder) {
      domains.add("reminders");
    }

    return {
      summary: `Created note "${created.note.title}".`,
      affectedDomains: Array.from(domains),
      beforeSnapshot: {},
      afterSnapshot: {
        createdNoteId: created.note.id,
        createdReminderIds: created.reminder ? [created.reminder.id] : [],
      },
      indexItems: [
        {
          entityType: "note",
          entityId: created.note.id,
          title: created.note.title,
          content: created.note.content,
        },
      ],
    };
  }

  private async executeNoteUpdate(
    userId: string,
    payload: Extract<AgentProposalPayload, { proposalType: "note.update" }>
  ): Promise<WorkspaceExecutionResult> {
    const [existing] = await this.database
      .select()
      .from(notes)
      .where(eq(notes.id, payload.noteId))
      .limit(1);

    if (!existing) {
      throw new AgentForbiddenError("Note not found or access denied.");
    }

    const updated = await this.noteService.updateNote(userId, existing.id, {
      ...(payload.title !== undefined ? { title: payload.title } : {}),
      ...(payload.content !== undefined ? { content: payload.content } : {}),
    });

    return {
      summary: `Updated note "${updated.title}".`,
      affectedDomains: ["notes"],
      beforeSnapshot: {
        note: {
          id: existing.id,
          title: existing.title,
          content: existing.content,
        },
      },
      afterSnapshot: { updatedNoteId: updated.id },
      indexItems: [
        {
          entityType: "note",
          entityId: updated.id,
          title: updated.title,
          content: updated.content,
        },
      ],
    };
  }

  private async executeHabitCheckIn(
    userId: string,
    timezone: string,
    payload: HabitCheckInProposal
  ): Promise<WorkspaceExecutionResult> {
    const beforeLogs: Array<{
      habitId: string;
      dateKey: string;
      status: HabitLogStatus | null;
      note: string | null;
      missReason: string | null;
    }> = [];
    const appliedLogKeys: string[] = [];
    const createdReminderTaskIds: string[] = [];
    const domains = new Set<AgentAffectedDomain>(["habits", "today"]);

    for (const entry of payload.entries) {
      const [ownedHabit] = await this.database
        .select({ id: habits.id, title: habits.title })
        .from(habits)
        .where(and(eq(habits.id, entry.habitId), eq(habits.userId, userId)))
        .limit(1);

      if (!ownedHabit) {
        throw new AgentForbiddenError("Habit not found or access denied.");
      }

      if (entry.status === "remind_later") {
        // Schedule a real timed reminder task later today without falsely marking 'missed'.
        const remindAtMs =
          entry.remindAtUtcMs ??
          this.computeDefaultEveningReminderMs(payload.dateKey, timezone);
        const created = await this.taskService.createTask(userId, {
          title: `Habit reminder: ${ownedHabit.title}`,
          description: entry.note
            ? `Scheduled from Folio Assistant: ${entry.note}`
            : `Reminder to complete "${ownedHabit.title}" today.`,
          priority: "medium",
          dueAt: remindAtMs,
          remindAt: remindAtMs,
          timezone,
        });
        createdReminderTaskIds.push(created.task.id);
        domains.add("tasks");
        domains.add("reminders");
        domains.add("sidebar");
        continue;
      }

      const [existingLog] = await this.database
        .select()
        .from(habitLogs)
        .where(
          and(
            eq(habitLogs.habitId, entry.habitId),
            eq(habitLogs.userId, userId),
            eq(habitLogs.dateKey, payload.dateKey)
          )
        )
        .limit(1);

      beforeLogs.push({
        habitId: entry.habitId,
        dateKey: payload.dateKey,
        status: existingLog?.status ?? null,
        note: existingLog?.note ?? null,
        missReason: existingLog?.missReason ?? null,
      });

      await this.habitService.logHabitDay(userId, timezone, {
        habitId: entry.habitId,
        dateKey: payload.dateKey,
        status: entry.status,
        note: entry.note ?? null,
        source: "manual",
      });

      if (entry.status === "missed" && entry.missReason) {
        await this.habitService
          .setHabitMissReason(userId, {
            habitId: entry.habitId,
            dateKey: payload.dateKey,
            reason: entry.missReason as never,
          })
          .catch(() => {});
      }

      appliedLogKeys.push(`${entry.habitId}::${payload.dateKey}`);
    }

    const loggedCount = appliedLogKeys.length;
    const remindedCount = createdReminderTaskIds.length;
    const parts: string[] = [];
    if (loggedCount > 0) {
      parts.push(`logged ${loggedCount} habit${loggedCount === 1 ? "" : "s"}`);
    }
    if (remindedCount > 0) {
      parts.push(
        `scheduled ${remindedCount} reminder${remindedCount === 1 ? "" : "s"}`
      );
    }

    return {
      summary:
        parts.length > 0
          ? `Habit check-in applied (${parts.join(", ")}).`
          : "Habit check-in applied.",
      affectedDomains: Array.from(domains),
      beforeSnapshot: {
        dateKey: payload.dateKey,
        logs: beforeLogs,
      },
      afterSnapshot: {
        dateKey: payload.dateKey,
        appliedLogKeys,
        createdReminderTaskIds,
      },
      indexItems: [],
    };
  }

  private computeDefaultEveningReminderMs(
    dateKey: string,
    timezone: string
  ): number {
    const nowMs = Date.now();
    const local = this.getLocalDateInfo(timezone, nowMs);
    if (dateKey === local.dateKey && local.localHour < 20) {
      const hoursUntilEvening = Math.max(1, 20 - local.localHour);
      return nowMs + hoursUntilEvening * 60 * 60 * 1000;
    }
    return nowMs + 60 * 60 * 1000;
  }

  private async executeHabitMonthRollover(
    userId: string,
    timezone: string,
    payload: HabitMonthRolloverProposal
  ): Promise<WorkspaceExecutionResult> {
    const currentWorkspace = await this.habitService.getMonthWorkspace(
      userId,
      timezone,
      { yearMonth: payload.targetYearMonth }
    );
    const previousTargetRosterIds = currentWorkspace.habits.map((h) => h.id);

    const createdHabitIds: string[] = [];
    const archivedHabitIds: string[] = [];
    const keptHabitIds: string[] = [];

    for (const keepItem of payload.keep) {
      const [owned] = await this.database
        .select({ id: habits.id })
        .from(habits)
        .where(and(eq(habits.id, keepItem.habitId), eq(habits.userId, userId)))
        .limit(1);
      if (owned) {
        keptHabitIds.push(owned.id);
      }
    }

    for (const addItem of payload.add) {
      const created = await this.habitService.createHabit(userId, timezone, {
        title: addItem.title,
        description: addItem.description ?? null,
        cadenceType: addItem.cadence,
        scheduledDays:
          addItem.cadence === "specific_days"
            ? addItem.scheduledDays && addItem.scheduledDays.length > 0
              ? addItem.scheduledDays
              : [1, 2, 3, 4, 5]
            : undefined,
        weeklyTargetCount:
          addItem.cadence === "weekly_target" ? 3 : undefined,
        preferredTime: addItem.preferredTime ?? null,
        targetYearMonth: payload.targetYearMonth,
      });
      createdHabitIds.push(created.id);
    }

    for (const archiveItem of payload.archive) {
      const [owned] = await this.database
        .select({ id: habits.id, isArchived: habits.isArchived })
        .from(habits)
        .where(
          and(eq(habits.id, archiveItem.habitId), eq(habits.userId, userId))
        )
        .limit(1);
      if (owned && !owned.isArchived) {
        await this.habitService.archiveHabit(userId, owned.id, true);
        archivedHabitIds.push(owned.id);
      }
    }

    const finalRosterIds = Array.from(
      new Set([...keptHabitIds, ...createdHabitIds])
    );

    await this.habitService.saveMonthRoster(userId, timezone, {
      yearMonth: payload.targetYearMonth,
      habitIds: finalRosterIds,
    });

    return {
      summary: `Rolled over ${payload.targetYearMonth}: kept ${keptHabitIds.length}, added ${createdHabitIds.length}, archived ${archivedHabitIds.length}.`,
      affectedDomains: ["habits", "today", "sidebar"],
      beforeSnapshot: {
        targetYearMonth: payload.targetYearMonth,
        previousTargetRosterIds,
        archivedHabitIds,
      },
      afterSnapshot: {
        targetYearMonth: payload.targetYearMonth,
        finalRosterIds,
        createdHabitIds,
        archivedHabitIds,
      },
      indexItems: [],
    };
  }

  private async executeOperationDraft(
    userId: string,
    payload: Extract<
      AgentProposalPayload,
      { proposalType: "operation.create_draft" }
    >
  ): Promise<WorkspaceExecutionResult> {
    // SECURITY INVARIANT: Agent-created operations are ALWAYS forced to visibility = 'private'.
    const normalizedVars: OperationVariable[] = payload.variables.map((v) => ({
      key: v.key,
      label: v.label,
      type: v.type,
      required: v.required,
      ...(v.type !== "secret" && v.defaultValue
        ? { defaultValue: v.defaultValue }
        : {}),
      ...(v.type === "select" && v.options && v.options.length > 0
        ? { options: v.options }
        : {}),
      ...(v.placeholder ? { placeholder: v.placeholder } : {}),
    }));

    const normalizedPrereqs: OperationPrerequisite[] = payload.prerequisites.map(
      (p, idx) => ({
        id: `prereq_${idx + 1}`,
        label: p.label,
        ...(p.detail ? { detail: p.detail } : {}),
      })
    );

    const normalizedSteps: OperationStep[] = payload.steps.map((s, idx) => ({
      key: `step_${idx + 1}`,
      position: generateStepPosition(idx),
      type: s.type,
      title: s.title,
      bodyMarkdown: s.bodyMarkdown ?? "",
      codeBlock: s.codeBlock ?? null,
      timerSeconds: s.timerSeconds ?? null,
      verificationCue: s.verificationCue ?? null,
      rollbackHint: s.rollbackHint ?? null,
      branchHint: s.branchHint ?? null,
    }));

    // Always re-run Secret Scanner server-side
    const scanReport = scanOperationForSecrets({
      title: payload.title,
      summary: payload.summary,
      variables: normalizedVars,
      prerequisites: normalizedPrereqs,
      steps: normalizedSteps,
    });

    const created = await this.operationService.createOperation(userId, {
      title: payload.title,
      summary: payload.summary,
      domain: payload.domain,
      difficulty: payload.difficulty ?? null,
      estimatedMinutes: payload.estimatedMinutes ?? null,
      tags: payload.tags,
      visibility: "private",
      variables: normalizedVars,
      prerequisites: normalizedPrereqs,
      steps: normalizedSteps,
      changeSummary: "Drafted privately via Folio Assistant",
      acknowledgeWarnings: false,
    });

    const indexContent = [
      created.operation.summary,
      ...normalizedSteps.map((s) => `${s.title}: ${s.bodyMarkdown}`),
    ]
      .filter(Boolean)
      .join("\n");

    return {
      summary: `Saved private Operation draft "${created.operation.title}" (${scanReport.findings.length} secret advisories).`,
      affectedDomains: ["operations", "sidebar"],
      beforeSnapshot: {},
      afterSnapshot: {
        createdOperationId: created.operation.id,
        visibility: "private",
      },
      createdEntityUrl: `/app/operations/${created.operation.id}/edit`,
      indexItems: [
        {
          entityType: "operation",
          entityId: created.operation.id,
          title: created.operation.title,
          content: indexContent,
        },
      ],
    };
  }

  async undoAction(input: {
    userId: string;
    timezone: string;
    actionType: string;
    beforeSnapshot: Record<string, unknown>;
    afterSnapshot: Record<string, unknown>;
  }): Promise<WorkspaceUndoResult> {
    const { userId, timezone, actionType, beforeSnapshot, afterSnapshot } =
      input;

    if (
      actionType === "task.actions" ||
      actionType === "task.create" ||
      actionType === "task.update"
    ) {
      const createdTaskIds = (afterSnapshot.createdTaskIds as string[]) ?? [];
      for (const taskId of createdTaskIds) {
        await this.taskService.deleteTask(userId, taskId).catch(() => {});
      }

      const createdReminderIds =
        (afterSnapshot.createdReminderIds as string[]) ?? [];
      for (const remId of createdReminderIds) {
        await this.reminderService.cancelReminder(userId, remId).catch(() => {});
      }

      const prevTasks =
        (beforeSnapshot.tasks as Array<{
          id: string;
          title: string;
          description: string | null;
          status: "todo" | "in_progress" | "done" | "archived";
          priority: "none" | "low" | "medium" | "high";
          dueAt: number | null;
        }>) ?? [];
      for (const prev of prevTasks) {
        await this.taskService
          .updateTask(userId, prev.id, {
            title: prev.title,
            description: prev.description,
            status: prev.status,
            priority: prev.priority,
            dueAt: prev.dueAt,
          })
          .catch(() => {});
      }

      return {
        summary: "Undid task changes cleanly.",
        affectedDomains: ["tasks", "reminders", "projects", "sidebar"],
      };
    }

    if (actionType === "reminder.schedule") {
      const createdReminderIds =
        (afterSnapshot.createdReminderIds as string[]) ?? [];
      for (const remId of createdReminderIds) {
        await this.reminderService.cancelReminder(userId, remId).catch(() => {});
      }
      return {
        summary: "Cancelled scheduled reminder.",
        affectedDomains: ["reminders", "tasks", "notes", "sidebar"],
      };
    }

    if (actionType === "note.create") {
      const noteId = afterSnapshot.createdNoteId as string | undefined;
      if (noteId) {
        await this.noteService.deleteNote(userId, noteId).catch(() => {});
      }
      return {
        summary: "Removed drafted note.",
        affectedDomains: ["notes", "reminders", "projects", "sidebar"],
      };
    }

    if (actionType === "note.update") {
      const prevNote = beforeSnapshot.note as
        | { id: string; title: string; content: string }
        | undefined;
      if (prevNote) {
        await this.noteService
          .updateNote(userId, prevNote.id, {
            title: prevNote.title,
            content: prevNote.content,
          })
          .catch(() => {});
      }
      return {
        summary: "Restored previous note content.",
        affectedDomains: ["notes"],
      };
    }

    if (actionType === "habit.check_in" || actionType === "habit.log") {
      const prevLogs =
        (beforeSnapshot.logs as Array<{
          habitId: string;
          dateKey: string;
          status: HabitLogStatus | null;
          note: string | null;
          missReason: string | null;
        }>) ?? [];

      for (const prev of prevLogs) {
        await this.habitService.logHabitDay(userId, timezone, {
          habitId: prev.habitId,
          dateKey: prev.dateKey,
          status: prev.status,
          note: prev.note,
          source: "manual",
        });
      }

      const createdReminderTaskIds =
        (afterSnapshot.createdReminderTaskIds as string[]) ?? [];
      for (const taskId of createdReminderTaskIds) {
        await this.taskService.deleteTask(userId, taskId).catch(() => {});
      }

      return {
        summary: "Restored previous habit check-in state.",
        affectedDomains: ["habits", "today", "tasks", "reminders", "sidebar"],
      };
    }

    if (actionType === "habit.month_rollover") {
      const targetYearMonth = beforeSnapshot.targetYearMonth as
        | string
        | undefined;
      const previousTargetRosterIds =
        (beforeSnapshot.previousTargetRosterIds as string[]) ?? [];
      const archivedHabitIds =
        (afterSnapshot.archivedHabitIds as string[]) ?? [];
      const createdHabitIds =
        (afterSnapshot.createdHabitIds as string[]) ?? [];

      for (const habitId of archivedHabitIds) {
        await this.habitService
          .archiveHabit(userId, habitId, false)
          .catch(() => {});
      }

      if (targetYearMonth) {
        await this.habitService.saveMonthRoster(userId, timezone, {
          yearMonth: targetYearMonth,
          habitIds: previousTargetRosterIds,
        });
      }

      for (const habitId of createdHabitIds) {
        await this.habitService.deleteHabit(userId, habitId).catch(() => {});
      }

      return {
        summary: "Reverted monthly habit rollover.",
        affectedDomains: ["habits", "today", "sidebar"],
      };
    }

    if (actionType === "operation.create_draft") {
      const opId = afterSnapshot.createdOperationId as string | undefined;
      if (opId) {
        await this.operationService.deleteOperation(userId, opId).catch(() => {});
      }
      return {
        summary: "Deleted private operation draft.",
        affectedDomains: ["operations", "sidebar"],
      };
    }

    throw new AgentValidationError(`Cannot undo unsupported action "${actionType}".`);
  }

  /** Helper used by Read Tools for timezone-accurate local time formatting. */
  getLocalDateInfo(timezone: string, referenceMs = Date.now()) {
    const formatWithTz = (tz: string) => {
      const date = new Date(referenceMs);
      const dateParts = new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(date);
      const timeParts = new Intl.DateTimeFormat("en-GB", {
        timeZone: tz,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).formatToParts(date);

      const get = (
        parts: Intl.DateTimeFormatPart[],
        type: Intl.DateTimeFormatPartTypes
      ) => parts.find((p) => p.type === type)?.value ?? "00";

      const dateKey = `${get(dateParts, "year")}-${get(dateParts, "month")}-${get(dateParts, "day")}`;
      const hourStr = get(timeParts, "hour");
      const minStr = get(timeParts, "minute");
      const localHour = Number.parseInt(hourStr, 10) % 24;
      return {
        dateKey,
        localTime: `${String(localHour).padStart(2, "0")}:${minStr}`,
        localHour,
      };
    };

    try {
      return formatWithTz(timezone);
    } catch {
      return formatWithTz("UTC");
    }
  }

  async listRemindersForUser(userId: string) {
    return this.database
      .select()
      .from(reminders)
      .where(
        and(eq(reminders.userId, userId), eq(reminders.status, "scheduled"))
      )
      .limit(30);
  }
}
