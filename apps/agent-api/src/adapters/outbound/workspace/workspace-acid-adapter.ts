import { ulid } from "ulidx";
import { and, eq, inArray, isNull, like, ne, or, sql } from "drizzle-orm";
import type {
  AffectedEntityRef,
  AgentAffectedDomain,
  AgentProposalPayload,
  CancelReminderProposal,
  CreateHabitProposal,
  HabitCheckInProposal,
  HabitMonthRolloverProposal,
  RescheduleReminderProposal,
  ReviseOperationDraftProposal,
  UpdateHabitProposal,
} from "@repo/contracts";
import { db, type AppDatabase } from "@repo/db";
import {
  habitLogs,
  habitComments,
  habitMonitorItems,
  habitMonthRosters,
  habits,
  notes,
  operations,
  operationMembers,
  operationInvitations,
  operationReferenceNotes,
  operationRuns,
  operationStepFlags,
  operationVersions,
  projectMembers,
  projects,
  projectInvitations,
  reminders,
  tasks,
  users,
  type HabitLogRecord,
  type HabitLogStatus,
  type ReminderRecord,
} from "@repo/db/schema";
import {
  scanOperationForSecrets,
  type OperationPrerequisite,
  type OperationStep,
  type OperationVariable,
} from "@repo/core/domain/operations";
import {
  HabitService,
} from "@repo/core/services/habit-service";
import { DrizzleHabitSocialRepository } from "@repo/core/dal/habits-social";
import { evaluateCommentWindow, resolveEffectivePolicy } from "@repo/core/domain/comment-window-policy";
import {
  NoteService,
} from "@repo/core/services/note-service";
import {
  OperationService,
} from "@repo/core/services/operation-service";
import {
  computeReminderHorizonStatus,
  ReminderService,
} from "@repo/core/services/reminder-service";
import {
  TaskService,
} from "@repo/core/services/task-service";
import { ProjectService } from "@repo/core/services/project-service";
import { DrizzleReminderRepository } from "@repo/core/dal/reminder-repository";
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
  AgentConflictError,
  AgentForbiddenError,
  AgentNotFoundError,
  AgentValidationError,
} from "../../../domain/errors/agent-errors";
import { executeWorkspaceBundle, undoWorkspaceBundle } from "./workspace-bundle";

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
    const database = this.database;
    this.reminderService = deps.reminderService ?? new ReminderService({ database });
    const scoped = { database, reminderService: this.reminderService };
    this.taskService = deps.taskService ?? new TaskService(scoped);
    this.noteService = deps.noteService ?? new NoteService(scoped);
    this.operationService = deps.operationService ?? new OperationService(scoped);
    this.habitService = deps.habitService ?? new HabitService({ database });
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
  ): Promise<{ id: string; name: string; hasOtherMembers: boolean }> {
    const [proj] = await this.database
      .select({ id: projects.id, name: projects.name, ownerId: projects.ownerId,
        hasOtherMembers: sql<number>`exists (
          select 1 from project_members as other
          where other.project_id = ${projects.id} and other.user_id <> ${userId}
        )`,
      })
      .from(projects)
      .where(eq(projects.id, projectId))
      .limit(1);

    if (!proj) {
      throw new AgentForbiddenError("Project not found or access denied.");
    }

    if (proj.ownerId === userId) {
      return { id: proj.id, name: proj.name, hasOtherMembers: Boolean(proj.hasOtherMembers) };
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

    return { id: proj.id, name: proj.name, hasOtherMembers: true };
  }

  async findWritableProjects(userId: string, query?: string) {
    const rows = await this.database
      .select({
        id: projects.id,
        name: projects.name,
        hasOtherMembers: sql<number>`exists (
          select 1 from project_members as other
          where other.project_id = ${projects.id} and other.user_id <> ${userId}
        )`,
      })
      .from(projectMembers)
      .innerJoin(projects, eq(projects.id, projectMembers.projectId))
      .where(and(
        eq(projectMembers.userId, userId),
        inArray(projectMembers.role, ["owner", "editor"]),
        query ? like(sql`lower(${projects.name})`, `%${query.toLowerCase()}%`) : undefined,
      ))
      .orderBy(projects.name, projects.id)
      .limit(13);
    return { projects: rows.slice(0, 12), more: rows.length > 12 };
  }

  async findAssignableMembers(userId: string, projectId: string, query?: string) {
    await this.assertCanWriteProject(userId, projectId);
    const rows = await this.database
      .select({ id: users.id, name: users.name })
      .from(projectMembers)
      .innerJoin(users, eq(users.id, projectMembers.userId))
      .where(and(
        eq(projectMembers.projectId, projectId),
        eq(users.isSuspended, false),
        query ? like(sql`lower(${users.name})`, `%${query.toLowerCase()}%`) : undefined,
      ))
      .orderBy(users.name, users.id)
      .limit(13);
    return { members: rows.slice(0, 12), more: rows.length > 12 };
  }

  async getTaskForProposal(userId: string, taskId: string) {
    const [task] = await this.database.select().from(tasks).where(eq(tasks.id, taskId)).limit(1);
    if (!task) throw new AgentNotFoundError("Task not found.");
    if (task.projectId) await this.assertCanWriteProject(userId, task.projectId);
    else if (task.userId !== userId) throw new AgentNotFoundError("Task not found.");
    return task;
  }

  async findWritableTasks(userId: string, title: string, projectId?: string) {
    const rows = await this.database.select({
      id: tasks.id, title: tasks.title, status: tasks.status, dueAt: tasks.dueAt,
      projectId: tasks.projectId, projectName: projects.name,
    }).from(tasks).leftJoin(projects, eq(projects.id, tasks.projectId)).where(and(
      or(
        and(isNull(tasks.projectId), eq(tasks.userId, userId)),
        sql`exists (select 1 from ${projectMembers}
          where ${projectMembers.projectId} = ${tasks.projectId}
            and ${projectMembers.userId} = ${userId}
            and ${projectMembers.role} in ('owner', 'editor'))`,
      ),
      projectId ? eq(tasks.projectId, projectId) : undefined,
      like(sql`lower(${tasks.title})`, `%${title.toLowerCase()}%`),
    )).orderBy(sql`lower(${tasks.title}) <> ${title.toLowerCase()}`, tasks.title, tasks.id).limit(13);
    return { tasks: rows.slice(0, 12), more: rows.length > 12 };
  }

  async getAssignableMember(userId: string, projectId: string, assigneeId: string) {
    await this.assertCanWriteProject(userId, projectId);
    const [member] = await this.database
      .select({ name: users.name })
      .from(projectMembers)
      .innerJoin(users, eq(users.id, projectMembers.userId))
      .where(and(eq(projectMembers.projectId, projectId), eq(users.id, assigneeId), eq(users.isSuspended, false)))
      .limit(1);
    if (!member) throw new AgentValidationError("Assignee must be an active project member.");
    return member;
  }

  async getOwnedProject(userId: string, projectId: string) {
    const [project] = await this.database.select().from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.ownerId, userId))).limit(1);
    if (!project) throw new AgentForbiddenError("Choose a project you own.");
    return project;
  }

  async findWritableNotes(userId: string, title?: string) {
    return this.database.select({ id: notes.id, title: notes.title, projectId: notes.projectId, updatedAt: notes.updatedAt })
      .from(notes).where(and(
        or(
          and(isNull(notes.projectId), eq(notes.userId, userId)),
          sql`exists (select 1 from ${projectMembers}
            where ${projectMembers.projectId} = ${notes.projectId}
              and ${projectMembers.userId} = ${userId}
              and ${projectMembers.role} in ('owner', 'editor'))`,
        ),
        title ? like(sql`lower(${notes.title})`, `%${title.toLowerCase()}%`) : undefined,
      )).orderBy(notes.title, notes.id).limit(12);
  }

  async getWritableNote(userId: string, noteId: string) {
    const [note] = await this.database.select().from(notes).where(eq(notes.id, noteId)).limit(1);
    if (!note || (note.projectId === null && note.userId !== userId)) {
      throw new AgentNotFoundError("Note not found.");
    }
    if (note.projectId) await this.assertCanWriteProject(userId, note.projectId);
    return note;
  }

  async findWritableHabits(userId: string, title?: string, includeArchived = false) {
    const rows = await this.database
      .select({
        id: habits.id,
        title: habits.title,
        description: habits.description,
        category: habits.category,
        cadenceType: habits.cadenceType,
        preferredTime: habits.preferredTime,
        linkedProjectId: habits.linkedProjectId,
        isArchived: habits.isArchived,
        updatedAt: habits.updatedAt,
      })
      .from(habits)
      .where(
        and(
          eq(habits.userId, userId),
          includeArchived ? undefined : eq(habits.isArchived, false),
          title ? like(sql`lower(${habits.title})`, `%${title.toLowerCase()}%`) : undefined,
        ),
      )
      // Active habits first so lookups prefer current rows over archived monthly clones.
      .orderBy(habits.isArchived, habits.title, habits.id)
      .limit(title ? 40 : 120);
    return rows;
  }

  /** Projects the user belongs to that have at least one other member. */
  async listSharedProjects(userId: string): Promise<Array<{ id: string; name: string; role: string }>> {
    return this.database.all<{ id: string; name: string; role: string }>(sql`
      select p.id, p.name, m.role from projects p
      inner join project_members m on m.project_id = p.id and m.user_id = ${userId}
      where exists (
        select 1 from project_members other
        where other.project_id = p.id and other.user_id <> ${userId}
      )
    `);
  }

  /** Full note content for any note the user can read (own personal note or a project they belong to). */
  async getReadableNote(userId: string, noteId: string) {
    const [row] = await this.database
      .select({
        id: notes.id,
        userId: notes.userId,
        title: notes.title,
        content: notes.content,
        tagsJson: notes.tagsJson,
        isPinned: notes.isPinned,
        projectId: notes.projectId,
        projectName: projects.name,
        createdAt: notes.createdAt,
        updatedAt: notes.updatedAt,
      })
      .from(notes)
      .leftJoin(projects, eq(projects.id, notes.projectId))
      .where(eq(notes.id, noteId))
      .limit(1);
    if (!row) throw new AgentNotFoundError("Note not found.");
    if (row.projectId === null) {
      if (row.userId !== userId) throw new AgentNotFoundError("Note not found.");
      return row;
    }
    const [membership] = await this.database
      .select({ role: projectMembers.role })
      .from(projectMembers)
      .where(and(eq(projectMembers.projectId, row.projectId), eq(projectMembers.userId, userId)))
      .limit(1);
    if (!membership) throw new AgentNotFoundError("Note not found.");
    return row;
  }

  /** The user's own Habit Circle status: pending requests and open review windows (no friends' habit data). */
  async getHabitCircleStatus(userId: string, nowMs = Date.now()) {
    const social = new DrizzleHabitSocialRepository(this.database);
    const [incoming, outgoing, monitoring, myMonitors, settings, owner] = await Promise.all([
      social.listIncomingPendingRequestsForUser(userId, nowMs),
      social.listOutgoingPendingRequestsForOwner(userId, nowMs),
      social.listMonitoringOwnersForUser(userId),
      social.listActiveMonitorsForOwner(userId),
      this.habitService.getSettings(userId),
      this.database.select({ timezone: users.timezone }).from(users).where(eq(users.id, userId)).limit(1),
    ]);
    const ownerTimezone = owner[0]?.timezone || "UTC";
    const reviewWindowsYouCanComment = monitoring.map((item) => {
      const state = evaluateCommentWindow(resolveEffectivePolicy(item.globalSettings, item.monitor), item.owner.timezone, nowMs);
      return { personName: item.owner.name, isOpen: state.isOpen, closesAtUtcMs: state.closesAtUtcMs, opensAtUtcMs: state.opensAtUtcMs };
    });
    const yourReviewWindows = myMonitors.map((monitor) => {
      const state = evaluateCommentWindow(resolveEffectivePolicy(settings, monitor), ownerTimezone, nowMs);
      return { reviewerName: monitor.monitorName, isOpen: state.isOpen, closesAtUtcMs: state.closesAtUtcMs, opensAtUtcMs: state.opensAtUtcMs };
    });
    return {
      incomingRequests: incoming.map((request) => ({ fromName: request.ownerName, expiresAtUtcMs: request.expiresAt })),
      outgoingRequestCount: outgoing.length,
      peopleYouSupport: reviewWindowsYouCanComment,
      openWindowsYouCanReview: reviewWindowsYouCanComment.filter((item) => item.isOpen).length,
      yourReviewers: yourReviewWindows,
    };
  }

  /** Operation runs the user started (newest first). */
  async listOperationRuns(userId: string, status: "in_progress" | "completed" | "abandoned" | "all" = "in_progress", limit = 25) {
    const rows = await this.database
      .select({
        runId: operationRuns.id,
        operationId: operationRuns.operationId,
        title: operationRuns.title,
        status: operationRuns.status,
        startedAt: operationRuns.startedAt,
        completedAt: operationRuns.completedAt,
        updatedAt: operationRuns.updatedAt,
        operationOwnerId: operations.ownerId,
        doneSteps: sql<number>`(select count(*) from operation_run_steps s where s.run_id = ${operationRuns.id} and s.status = 'done')`,
        totalSteps: sql<number>`(select count(*) from operation_run_steps s where s.run_id = ${operationRuns.id})`,
      })
      .from(operationRuns)
      .innerJoin(operations, eq(operations.id, operationRuns.operationId))
      .where(and(
        eq(operationRuns.runnerId, userId),
        status === "all" ? undefined : eq(operationRuns.status, status),
      ))
      .orderBy(sql`${operationRuns.updatedAt} desc`, operationRuns.id)
      .limit(Math.min(Math.max(limit, 1), 50));
    return rows;
  }

  async getOwnedHabit(userId: string, habitId: string) {
    const [habit] = await this.database
      .select()
      .from(habits)
      .where(and(eq(habits.id, habitId), eq(habits.userId, userId)))
      .limit(1);
    if (!habit) throw new AgentNotFoundError("Habit not found.");
    return habit;
  }

  async findWritableReminders(userId: string, query?: string) {
    const rows = await this.database
      .select({
        id: reminders.id,
        taskId: reminders.taskId,
        noteId: reminders.noteId,
        taskTitle: tasks.title,
        noteTitle: notes.title,
        remindAt: reminders.remindAt,
        timezone: reminders.timezone,
        status: reminders.status,
        version: reminders.version,
      })
      .from(reminders)
      .leftJoin(tasks, eq(tasks.id, reminders.taskId))
      .leftJoin(notes, eq(notes.id, reminders.noteId))
      .where(
        and(
          eq(reminders.userId, userId),
          inArray(reminders.status, ["scheduled", "pending_far", "snoozed"]),
        ),
      )
      .orderBy(reminders.remindAt, reminders.id)
      .limit(40);

    const lower = query?.trim().toLowerCase();
    const mapped = rows
      .map((row) => ({
        reminderId: row.id,
        targetType: (row.taskId ? "task" : "note") as "task" | "note",
        targetId: (row.taskId ?? row.noteId) ?? "",
        targetTitle: row.taskTitle ?? row.noteTitle ?? "Untitled item",
        remindAtUtcMs: row.remindAt,
        timezone: row.timezone,
        status: row.status,
        version: row.version,
      }))
      .filter((item) => !lower || item.targetTitle.toLowerCase().includes(lower));
    return mapped.slice(0, 20);
  }

  async getOwnedReminder(userId: string, reminderId: string) {
    const [row] = await this.database
      .select({
        reminder: reminders,
        taskTitle: tasks.title,
        noteTitle: notes.title,
      })
      .from(reminders)
      .leftJoin(tasks, eq(tasks.id, reminders.taskId))
      .leftJoin(notes, eq(notes.id, reminders.noteId))
      .where(and(eq(reminders.id, reminderId), eq(reminders.userId, userId)))
      .limit(1);
    if (!row) throw new AgentNotFoundError("Reminder not found.");
    return {
      reminder: row.reminder,
      targetType: (row.reminder.taskId ? "task" : "note") as "task" | "note",
      targetTitle: row.taskTitle ?? row.noteTitle ?? "Untitled item",
    };
  }

  async executeProposal(input: {
    userId: string;
    timezone: string;
    payload: AgentProposalPayload;
    automaticallyApply?: boolean;
  }): Promise<WorkspaceExecutionResult> {
    const { userId, timezone, payload } = input;
    if (payload.proposalType === "workspace.bundle") {
      return executeWorkspaceBundle(this, userId, payload, input.automaticallyApply);
    }

    if (input.automaticallyApply) {
      // Security double-lock in Auto (Full Access) Mode: Operations must always
      // stay private drafts, and all target records still pass ownership/editor checks below.
      if (
        payload.proposalType === "operation.create_draft" &&
        payload.visibility !== "private"
      ) {
        throw new AgentValidationError("Agent operation drafts must always remain private.");
      }
    }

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
              title: payload.title ?? (await this.getTaskForProposal(userId, payload.taskId)).title,
              description: payload.description,
              status: payload.status,
              priority: payload.priority,
              dueAtUtcMs: payload.dueAtUtcMs,
              timezone,
            },
          ],
        });
      case "reminder.schedule":
        return this.executeScheduleReminder(userId, payload);
      case "reminder.reschedule":
        return this.executeRescheduleReminder(userId, payload);
      case "reminder.cancel":
        return this.executeCancelReminder(userId, payload);
      case "note.create":
        return this.executeNoteCreate(userId, payload.timezone || timezone, payload);
      case "note.update":
        return this.executeNoteUpdate(userId, payload);
      case "habit.create":
        return this.executeHabitCreate(userId, timezone, payload);
      case "habit.update":
        return this.executeHabitUpdate(userId, payload);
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
      case "project.create":
      case "project.update":
        return this.executeProjectChange(userId, payload);
      case "operation.revise_draft":
        return this.executeOperationRevision(userId, payload);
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
    const selected = payload.actions.filter((action) =>
      action.selected !== false && (action.includeTask !== false || action.note),
    );
    if (selected.length === 0) {
      throw new AgentValidationError("Select at least one task action to apply.");
    }

    const beforeTasks = new Map<string, typeof tasks.$inferSelect>();
    const linkedLogs = new Map<string, { habitId: string; dateKey: string; before: HabitLogRecord | null }>();
    const changedTasks = new Map<string, typeof tasks.$inferSelect>();
    const createdNotes: Array<{ id: string; updatedAt: number }> = [];
    const cancelledReminders = new Map<string, ReminderRecord>();
    const createdTaskIds: string[] = [];
    const createdReminderIds: string[] = [];
    const updatedTaskIds: string[] = [];
    const indexItems: EntityToIndex[] = [];
    const domains = new Set<AgentAffectedDomain>(["tasks", "today", "sidebar"]);

    const createNote = async (note: NonNullable<(typeof selected)[number]["note"]>, projectId: string | null, zone: string) => {
      const created = await this.noteService.createNote(userId, {
        title: note.title,
        content: note.content,
        projectId,
        remindAt: note.remindAtUtcMs,
        timezone: zone,
      });
      createdNotes.push({ id: created.note.id, updatedAt: created.note.updatedAt });
      domains.add("notes");
      if (created.reminder) {
        createdReminderIds.push(created.reminder.id);
        domains.add("reminders");
      }
      indexItems.push({ entityType: "note", entityId: created.note.id, title: created.note.title, content: created.note.content });
    };

    let taskCount = 0;
    for (const action of selected) {
      if (action.kind === "reschedule" && action.dueAtUtcMs === undefined) {
        throw new AgentValidationError("Choose a due date or explicitly clear it to reschedule the task.");
      }
      if (action.projectId) {
        await this.assertCanWriteProject(userId, action.projectId);
        domains.add("projects");
      }

      if (action.includeTask === false) {
        if (action.kind !== "create" || !action.note) {
          throw new AgentValidationError("Select a task action or a new note.");
        }
        await createNote(action.note, action.projectId ?? null, action.timezone || timezone);
        continue;
      }
      taskCount++;

      if (action.kind === "create") {
        if ((action.status === "done" || action.status === "archived") && action.remindAtUtcMs != null) {
          throw new AgentValidationError("An active reminder needs an open task.");
        }
        if (action.assigneeId) {
          if (!action.projectId) throw new AgentValidationError("Choose a project before assigning a task.");
          await this.getAssignableMember(userId, action.projectId, action.assigneeId);
        }
        const created = await this.taskService.createTask(userId, {
          title: action.title,
          description: action.description ?? null,
          projectId: action.projectId ?? null,
          priority: action.priority,
          assigneeId: action.assigneeId,
          dueAt: action.dueAtUtcMs ?? null,
          remindAt: action.remindAtUtcMs ?? null,
          timezone: action.timezone || timezone,
        });
        const task = action.status && action.status !== created.task.status
          ? await this.taskService.updateTask(userId, created.task.id, { status: action.status })
          : created.task;
        createdTaskIds.push(task.id);
        changedTasks.set(task.id, task);
        if (action.note) await createNote(action.note, task.projectId, action.timezone || timezone);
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

      const existing = await this.getTaskForProposal(userId, action.taskId);
      const originallyRead = beforeTasks.get(existing.id) ?? existing;
      if (action.expectedUpdatedAt !== undefined && action.expectedUpdatedAt !== originallyRead.updatedAt) {
        throw new AgentConflictError("The task changed. Ask for a fresh proposal.");
      }
      const targetProjectId =
        action.projectId !== undefined ? action.projectId : existing.projectId;
      if (existing.projectId || targetProjectId) domains.add("projects");
      if (targetProjectId && targetProjectId !== existing.projectId) {
        await this.assertCanWriteProject(userId, targetProjectId);
      }
      if (action.assigneeId) {
        if (!targetProjectId) throw new AgentValidationError("Choose a project before assigning a task.");
        await this.getAssignableMember(userId, targetProjectId, action.assigneeId);
      }
      if (action.note) throw new AgentValidationError("A dependent note requires a new task.");
      if (action.kind !== "attach_reminder" && !beforeTasks.has(existing.id)) {
        beforeTasks.set(existing.id, existing);
      }
      if (existing.userId === userId && existing.habitId && existing.habitDateKey &&
        (action.kind === "complete" || action.kind !== "attach_reminder" && action.status !== undefined)) {
        const habitId = existing.habitId;
        const dateKey = existing.habitDateKey;
        const key = `${habitId}::${dateKey}`;
        if (!linkedLogs.has(key)) linkedLogs.set(key, { habitId, dateKey, before: await this.readHabitLog(userId, habitId, dateKey) });
      }

      if (action.kind === "complete" || (action.kind !== "attach_reminder" &&
        (action.status === "done" || action.status === "archived"))) {
        const activeReminders = await this.database.select().from(reminders).where(and(
          eq(reminders.userId, userId), eq(reminders.taskId, existing.id),
          inArray(reminders.status, ["scheduled", "pending_far", "snoozed"]),
        ));
        for (const reminder of activeReminders) {
          if (!createdReminderIds.includes(reminder.id)) cancelledReminders.set(reminder.id, reminder);
        }
        domains.add("reminders");
      }

      if (action.kind === "complete") {
        const { task } = await this.taskService.toggleTaskStatus(userId, existing.id, "done");
        changedTasks.set(task.id, task);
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
        const movedOutOfProject = action.projectId !== undefined && action.projectId !== existing.projectId;
        const nextAssigneeId =
          action.assigneeId !== undefined
            ? action.assigneeId
            : movedOutOfProject && !targetProjectId
              ? null
              : undefined;
        const updated = await this.taskService.updateTask(userId, existing.id, {
          ...(action.kind === "update" ? { title: action.title } : {}),
          ...(action.projectId !== undefined ? { projectId: action.projectId } : {}),
          ...(nextAssigneeId !== undefined ? { assigneeId: nextAssigneeId } : {}),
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
        changedTasks.set(updated.id, updated);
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

    const affectedEntities: AffectedEntityRef[] = [
      ...createdTaskIds.map((id) => ({
        entityType: "task" as const,
        id,
        title: changedTasks.get(id)?.title,
        action: "created" as const,
      })),
      ...updatedTaskIds.map((id) => ({
        entityType: "task" as const,
        id,
        title: changedTasks.get(id)?.title,
        action: "updated" as const,
      })),
      ...createdNotes.map(({ id }) => ({
        entityType: "note" as const,
        id,
        title: indexItems.find((item) => item.entityType === "note" && item.entityId === id)?.title,
        action: "created" as const,
      })),
      ...createdReminderIds.map((id) => ({
        entityType: "reminder" as const,
        id,
        action: "created" as const,
      })),
    ];

    return {
      summary: taskCount
        ? `Applied ${taskCount} task ${taskCount === 1 ? "action" : "actions"}${createdNotes.length ? ` and created ${createdNotes.length} ${createdNotes.length === 1 ? "note" : "notes"}` : ""}.`
        : `Created ${createdNotes.length} ${createdNotes.length === 1 ? "note" : "notes"}.`,
      affectedDomains: Array.from(domains),
      beforeSnapshot: {
        tasks: [...beforeTasks.values()],
        cancelledReminders: [...cancelledReminders.values()],
      },
      afterSnapshot: {
        createdTaskIds,
        updatedTaskIds,
        createdNotes,
        changedTasks: [...changedTasks.values()].map(({ id, updatedAt }) => ({ id, updatedAt })),
        createdReminderIds,
        createdReminderVersions: await this.getReminderVersions(createdReminderIds),
        linkedLogs: await Promise.all([...linkedLogs.values()].map(async (entry) => ({
          ...entry, after: await this.readHabitLog(userId, entry.habitId, entry.dateKey),
        }))),
      },
      affectedEntities,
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
      summary: payload.targetTitle ? `Scheduled reminder for "${payload.targetTitle}".` : "Scheduled reminder.",
      affectedDomains: ["reminders", "tasks", "notes", "sidebar"],
      beforeSnapshot: {},
      afterSnapshot: { createdReminderIds: [rem.id], createdReminderVersions: [{ id: rem.id, version: rem.version }] },
      affectedEntities: [{ entityType: "reminder", id: rem.id, title: payload.targetTitle, action: "created" }],
      indexItems: [],
    };
  }

  private async executeRescheduleReminder(
    userId: string,
    payload: RescheduleReminderProposal,
  ): Promise<WorkspaceExecutionResult> {
    const { reminder: existing, targetTitle } = await this.getOwnedReminder(userId, payload.reminderId);
    if (existing.version !== payload.expectedVersion) {
      throw new AgentConflictError("The reminder changed. Ask for a fresh proposal.");
    }
    const updated = await this.reminderService.rescheduleReminder(userId, existing.id, {
      remindAt: payload.remindAtUtcMs,
      timezone: payload.timezone,
      expectedVersion: existing.version,
    });
    return {
      summary: `Rescheduled reminder for "${targetTitle}".`,
      affectedDomains: ["reminders", "tasks", "notes", "sidebar"],
      beforeSnapshot: {
        reminder: {
          id: existing.id,
          remindAt: existing.remindAt,
          timezone: existing.timezone,
          status: existing.status,
          version: existing.version,
        },
      },
      afterSnapshot: {
        reminderId: updated.id,
        version: updated.version,
        status: updated.status,
      },
      affectedEntities: [{ entityType: "reminder", id: updated.id, title: targetTitle, action: "updated" }],
      indexItems: [],
    };
  }

  private async executeCancelReminder(
    userId: string,
    payload: CancelReminderProposal,
  ): Promise<WorkspaceExecutionResult> {
    const { reminder: existing, targetTitle } = await this.getOwnedReminder(userId, payload.reminderId);
    if (existing.version !== payload.expectedVersion) {
      throw new AgentConflictError("The reminder changed. Ask for a fresh proposal.");
    }
    const cancelled = await this.reminderService.cancelReminder(userId, existing.id, existing.version);
    return {
      summary: `Cancelled reminder for "${targetTitle}".`,
      affectedDomains: ["reminders", "tasks", "notes", "sidebar"],
      beforeSnapshot: {
        reminder: {
          id: existing.id,
          remindAt: existing.remindAt,
          timezone: existing.timezone,
          status: existing.status,
          version: existing.version,
        },
      },
      afterSnapshot: {
        reminderId: cancelled.id,
        version: cancelled.version,
        status: cancelled.status,
      },
      affectedEntities: [{ entityType: "reminder", id: cancelled.id, title: targetTitle, action: "cancelled" }],
      indexItems: [],
    };
  }

  private async executeHabitCreate(
    userId: string,
    timezone: string,
    payload: CreateHabitProposal,
  ): Promise<WorkspaceExecutionResult> {
    if (payload.linkedProjectId) {
      await this.assertCanWriteProject(userId, payload.linkedProjectId);
    }
    const created = await this.habitService.createHabit(userId, timezone, {
      title: payload.title,
      description: payload.description ?? null,
      category: payload.category ?? null,
      cadenceType: payload.cadenceType,
      scheduledDays:
        payload.cadenceType === "specific_days"
          ? payload.scheduledDays && payload.scheduledDays.length > 0
            ? payload.scheduledDays
            : [1, 2, 3, 4, 5]
          : undefined,
      weeklyTargetCount:
        payload.cadenceType === "weekly_target"
          ? payload.weeklyTargetCount ?? 3
          : undefined,
      preferredTime: payload.preferredTime ?? null,
      energyNeed: payload.energyNeed,
      place: payload.place,
      tags: payload.tags,
      linkedProjectId: payload.linkedProjectId ?? null,
      autoSyncDailyTask: payload.autoSyncDailyTask,
      targetYearMonth: payload.targetYearMonth,
    });
    return {
      summary: `Created habit "${created.title}".`,
      affectedDomains: payload.linkedProjectId ? ["habits", "today", "projects", "sidebar"] : ["habits", "today", "sidebar"],
      beforeSnapshot: {},
      afterSnapshot: {
        createdHabitId: created.id,
        updatedAt: created.updatedAt,
      },
      affectedEntities: [{ entityType: "habit", id: created.id, title: created.title, action: "created" }],
      indexItems: [],
    };
  }

  private async executeHabitUpdate(
    userId: string,
    payload: UpdateHabitProposal,
  ): Promise<WorkspaceExecutionResult> {
    const existing = await this.getOwnedHabit(userId, payload.habitId);
    if (existing.updatedAt !== payload.expectedUpdatedAt) {
      throw new AgentConflictError("The habit changed. Ask for a fresh proposal.");
    }
    if (payload.linkedProjectId) {
      await this.assertCanWriteProject(userId, payload.linkedProjectId);
    }
    const updated = await this.habitService.updateHabit(userId, existing.id, {
      ...(payload.title !== undefined ? { title: payload.title } : {}),
      ...(payload.description !== undefined ? { description: payload.description } : {}),
      ...(payload.category !== undefined ? { category: payload.category } : {}),
      ...(payload.cadenceType !== undefined ? { cadenceType: payload.cadenceType } : {}),
      ...(payload.scheduledDays !== undefined ? { scheduledDays: payload.scheduledDays } : {}),
      ...(payload.weeklyTargetCount !== undefined ? { weeklyTargetCount: payload.weeklyTargetCount } : {}),
      ...(payload.preferredTime !== undefined ? { preferredTime: payload.preferredTime } : {}),
      ...(payload.energyNeed !== undefined ? { energyNeed: payload.energyNeed } : {}),
      ...(payload.place !== undefined ? { place: payload.place } : {}),
      ...(payload.tags !== undefined ? { tags: payload.tags } : {}),
      ...(payload.linkedProjectId !== undefined ? { linkedProjectId: payload.linkedProjectId } : {}),
      ...(payload.autoSyncDailyTask !== undefined ? { autoSyncDailyTask: payload.autoSyncDailyTask } : {}),
      ...(payload.isArchived !== undefined ? { isArchived: payload.isArchived } : {}),
    });
    return {
      summary: `Updated habit "${updated.title}".`,
      affectedDomains: existing.linkedProjectId || updated.linkedProjectId
        ? ["habits", "today", "projects", "sidebar"]
        : ["habits", "today", "sidebar"],
      beforeSnapshot: {
        habit: {
          id: existing.id,
          title: existing.title,
          description: existing.description,
          category: existing.category,
          cadenceType: existing.cadenceType,
          scheduledDays: JSON.parse(existing.scheduledDaysJson) as number[],
          weeklyTargetCount: existing.weeklyTargetCount,
          preferredTime: existing.preferredTime,
          energyNeed: existing.energyNeed,
          place: existing.place,
          tags: JSON.parse(existing.tagsJson) as string[],
          linkedProjectId: existing.linkedProjectId,
          autoSyncDailyTask: existing.autoSyncDailyTask,
          isArchived: existing.isArchived,
        },
      },
      afterSnapshot: {
        updatedHabitId: updated.id,
        updatedAt: updated.updatedAt,
      },
      affectedEntities: [{ entityType: "habit", id: updated.id, title: updated.title, action: "updated" }],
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
        noteUpdatedAt: created.note.updatedAt,
        createdReminderIds: created.reminder ? [created.reminder.id] : [],
        createdReminderVersions: created.reminder ? [{ id: created.reminder.id, version: created.reminder.version }] : [],
      },
      affectedEntities: [
        { entityType: "note", id: created.note.id, title: created.note.title, action: "created" },
        ...(created.reminder ? [{ entityType: "reminder" as const, id: created.reminder.id, title: created.note.title, action: "created" as const }] : []),
      ],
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
    const existing = await this.getWritableNote(userId, payload.noteId);
    if (payload.expectedUpdatedAt && existing.updatedAt !== payload.expectedUpdatedAt) {
      throw new AgentConflictError("The note changed. Ask for a fresh proposal.");
    }
    if (payload.append !== undefined && payload.content !== undefined) {
      throw new AgentValidationError("Choose either to append to the note or replace its content.");
    }
    if (payload.projectId && payload.projectId !== existing.projectId) {
      await this.assertCanWriteProject(userId, payload.projectId);
    }
    const content = payload.append === undefined
      ? payload.content
      : [existing.content, payload.append].filter(Boolean).join("\n\n");
    if (content && content.length > 50000) throw new AgentValidationError("The note would be too long.");

    const updated = await this.noteService.updateNote(userId, existing.id, {
      ...(payload.title !== undefined ? { title: payload.title } : {}),
      ...(content !== undefined ? { content } : {}),
      ...(payload.tags !== undefined ? { tags: payload.tags } : {}),
      ...(payload.projectId !== undefined ? { projectId: payload.projectId } : {}),
      ...(payload.isPinned !== undefined ? { isPinned: payload.isPinned } : {}),
    });

    return {
      summary: payload.isPinned !== undefined && payload.title === undefined && content === undefined &&
        payload.tags === undefined && payload.projectId === undefined
        ? `${payload.isPinned ? "Pinned" : "Unpinned"} note "${updated.title}".`
        : `Updated note "${updated.title}".`,
      affectedDomains: existing.projectId || updated.projectId ? ["notes", "projects"] : ["notes"],
      beforeSnapshot: {
        note: {
          id: existing.id,
          title: existing.title,
          content: existing.content,
          tags: JSON.parse(existing.tagsJson) as string[],
          projectId: existing.projectId,
          isPinned: existing.isPinned,
        },
      },
      afterSnapshot: { updatedNoteId: updated.id, noteUpdatedAt: updated.updatedAt },
      affectedEntities: [{ entityType: "note", id: updated.id, title: updated.title, action: "updated" }],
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
    payload: HabitCheckInProposal,
  ): Promise<WorkspaceExecutionResult> {
    const beforeLogs: Array<{
      habitId: string;
      dateKey: string;
      status: HabitLogStatus | null;
      note: string | null;
      missReason: HabitLogRecord["missReason"];
      source: HabitLogRecord["source"];
    }> = [];
    const appliedLogs: HabitLogRecord[] = [];
    const createdReminderTaskIds: string[] = [];
    const createdReminderTasks: { id: string; updatedAt: number }[] = [];
    const createdReminderIds: string[] = [];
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
            ? `Scheduled from Panda: ${entry.note}`
            : `Reminder to complete "${ownedHabit.title}" today.`,
          priority: "medium",
          dueAt: remindAtMs,
          remindAt: remindAtMs,
          timezone,
        });
        createdReminderTaskIds.push(created.task.id);
        createdReminderTasks.push({ id: created.task.id, updatedAt: created.task.updatedAt });
        if (created.reminder) createdReminderIds.push(created.reminder.id);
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
        source: existingLog?.source ?? "manual",
      });

      const result = await this.habitService.logHabitDay(userId, timezone, {
        habitId: entry.habitId,
        dateKey: payload.dateKey,
        status: entry.status,
        note: entry.note ?? null,
        source: "manual",
      });

      const savedLog = entry.status === "missed" && entry.missReason
        ? await this.habitService.setHabitMissReason(userId, {
            habitId: entry.habitId,
            dateKey: payload.dateKey,
            reason: entry.missReason as HabitLogRecord["missReason"],
          }, timezone)
        : result.log;
      if (savedLog) appliedLogs.push(savedLog);
    }

    const loggedCount = appliedLogs.length;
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
        appliedLogs,
        createdReminderTaskIds,
        createdReminderTasks,
        createdReminderIds,
        createdReminderVersions: await this.getReminderVersions(createdReminderIds),
      },
      affectedEntities: payload.entries.map((entry) => ({
        entityType: "habit" as const,
        id: entry.habitId,
        title: entry.habitTitle,
        action: "logged" as const,
      })),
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
    const priorRoster = await this.readMonthRoster(userId, payload.targetYearMonth);
    const existingIds = [...new Set([...payload.keep, ...payload.archive].map(({ habitId }) => habitId))];
    const priorHabitMetadata = await this.database.select({ id: habits.id, isArchived: habits.isArchived, startDate: habits.startDate })
      .from(habits).where(and(eq(habits.userId, userId), inArray(habits.id, existingIds)));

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
        priorHabitMetadata,
        priorRoster,
        archivedHabitIds,
      },
      afterSnapshot: {
        targetYearMonth: payload.targetYearMonth,
        finalRosterIds,
        createdHabitIds,
        archivedHabitIds,
        roster: await this.readMonthRoster(userId, payload.targetYearMonth),
        createdRosters: await this.readCreatedHabitRosters(userId, createdHabitIds),
        trackedHabits: await this.database.select({ id: habits.id, updatedAt: habits.updatedAt })
          .from(habits).where(and(eq(habits.userId, userId), inArray(habits.id, [...createdHabitIds, ...existingIds]))),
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
      status: "draft",
      variables: normalizedVars,
      prerequisites: normalizedPrereqs,
      steps: normalizedSteps,
      changeSummary: "Drafted privately via Panda",
      acknowledgeWarnings: false,
    });

    const indexContent = [
      created.operation.summary,
      ...normalizedSteps.map((s) => `${s.title}: ${s.bodyMarkdown}`),
    ]
      .filter(Boolean)
      .join("\n");

    return {
      summary: `Saved private Operation draft "${created.operation.title}" (${scanReport.findings.length} secret advisories). Open in Builder to publish.`,
      affectedDomains: ["operations", "sidebar"],
      beforeSnapshot: {},
      afterSnapshot: {
        createdOperationId: created.operation.id,
        editVersion: created.operation.editVersion,
        visibility: "private",
        status: "draft",
      },
      createdEntityUrl: `/app/operations/${created.operation.id}/edit`,
      affectedEntities: [{ entityType: "operation", id: created.operation.id, title: created.operation.title, action: "created" }],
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

  private async executeProjectChange(
    userId: string,
    payload: Extract<AgentProposalPayload, { proposalType: "project.create" | "project.update" }>,
  ): Promise<WorkspaceExecutionResult> {
    const service = new ProjectService({ database: this.database, reminderService: this.reminderService });
    const previous = payload.proposalType === "project.update"
      ? await this.getOwnedProject(userId, payload.projectId)
      : null;
    if (payload.proposalType === "project.update" && previous?.updatedAt !== payload.expectedUpdatedAt) {
      throw new AgentConflictError("The project changed. Ask for a fresh proposal.");
    }
    const project = payload.proposalType === "project.create"
      ? await service.createProject(userId, payload)
      : await service.updateProject(payload.projectId, userId, payload);
    return {
      summary: `${previous ? "Updated" : "Created"} project "${project.name}".`,
      affectedDomains: ["projects", "sidebar"],
      beforeSnapshot: previous ? { name: previous.name, description: previous.description } : {},
      afterSnapshot: { projectId: project.id, updatedAt: project.updatedAt },
      createdEntityUrl: `/app/projects/${project.id}`,
      affectedEntities: [{ entityType: "project", id: project.id, title: project.name, action: previous ? "updated" : "created" }],
      indexItems: [],
    };
  }

  async findOwnedOperations(userId: string, name?: string) {
    return this.database.select({ id: operations.id, title: operations.title, visibility: operations.visibility })
      .from(operations)
      .where(and(
        eq(operations.ownerId, userId),
        eq(operations.isArchived, false),
        name ? like(sql`lower(${operations.title})`, `%${name.toLowerCase()}%`) : undefined,
      ))
      .orderBy(operations.title, operations.id)
      .limit(12);
  }

  async canReviseOperationInPlace(userId: string, operation: typeof operations.$inferSelect) {
    if (operation.ownerId !== userId || operation.visibility !== "private" || operation.shareWithProject) return false;
    const [member] = await this.database.select({ id: operationMembers.userId }).from(operationMembers)
      .where(eq(operationMembers.operationId, operation.id)).limit(1);
    if (member) return false;
    const [invitation] = await this.database.select({ id: operationInvitations.id }).from(operationInvitations)
      .where(and(eq(operationInvitations.operationId, operation.id), eq(operationInvitations.status, "pending"),
        sql`${operationInvitations.expiresAt} > ${Date.now()}`)).limit(1);
    return !invitation;
  }

  async hasUntrustedOperationHistory(operation: typeof operations.$inferSelect) {
    if (operation.forkedFromId !== null) return true;
    // A later owner-authored version can retain imported or collaborator-authored content.
    const [version] = await this.database.select({ id: operationVersions.id })
      .from(operationVersions)
      .where(and(eq(operationVersions.operationId, operation.id), or(
        isNull(operationVersions.createdById),
        ne(operationVersions.createdById, operation.ownerId),
        and(eq(operationVersions.versionNumber, 1), or(
          like(operationVersions.changeSummary, 'Forked from "%'),
          eq(operationVersions.changeSummary, "Revised privately via Panda"),
        )),
      )))
      .limit(1);
    return Boolean(version);
  }

  buildOperationRevisionSteps(existingSteps: readonly OperationStep[], changes: ReviseOperationDraftProposal["changes"]) {
    const steps = [...existingSteps];
    const locate = (key: string) => {
      const index = steps.findIndex((step) => step.key === key);
      if (index < 0) throw new AgentValidationError("One of the proposed changes refers to a missing step.");
      return index;
    };
    const insertionPoint = (after?: string | null) =>
      after === undefined ? steps.length : after === null ? 0 : locate(after) + 1;
    for (const change of changes) {
      if (change.kind === "add") {
        steps.splice(insertionPoint(change.afterStepKey), 0, {
          ...change.step, key: ulid(), position: "", codeBlock: change.step.codeBlock ?? null,
        });
        continue;
      }
      const index = locate(change.stepKey);
      if (change.kind === "update") {
        steps[index] = { ...steps[index]!, ...change.patch };
      } else {
        const [step] = steps.splice(index, 1);
        if (change.kind === "move") steps.splice(insertionPoint(change.afterStepKey), 0, step!);
      }
    }
    if (steps.length < 1 || steps.length > 50) throw new AgentValidationError("An Operation must have between one and 50 steps.");
    return steps.map((step, index) => ({ ...step, position: generateStepPosition(index) }));

  }

  private async executeOperationRevision(userId: string, payload: ReviseOperationDraftProposal): Promise<WorkspaceExecutionResult> {
    const detail = await this.operationService.getOperationDetail(userId, payload.operationId);
    const operation = detail.operation;
    if (operation.ownerId !== userId || operation.isArchived) {
      throw new AgentForbiddenError("Choose an active operation you own.");
    }
    if (operation.editVersion !== payload.expectedEditVersion ||
      (!payload.saveAsCopy && !await this.canReviseOperationInPlace(userId, operation))) {
      throw new AgentConflictError("The operation changed. Ask for a fresh revision.");
    }

    const meta = payload.metadata;
    const hasMetaChanges = Boolean(
      meta && Object.values(meta).some((value) => value !== undefined),
    );
    if (!hasMetaChanges && payload.changes.length === 0) {
      throw new AgentValidationError("Specify at least one metadata edit or step change for this Operation.");
    }

    const ordered = payload.changes.length > 0
      ? this.buildOperationRevisionSteps(detail.currentVersion.steps, payload.changes)
      : detail.currentVersion.steps;

    const nextVariables: OperationVariable[] = meta?.variables
      ? meta.variables.map((v) => ({
          key: v.key,
          label: v.label,
          type: v.type,
          required: v.required,
          ...(v.type !== "secret" && v.defaultValue ? { defaultValue: v.defaultValue } : {}),
          ...(v.type === "select" && v.options?.length ? { options: v.options } : {}),
          ...(v.placeholder ? { placeholder: v.placeholder } : {}),
        }))
      : detail.currentVersion.variables;

    const nextPrerequisites: OperationPrerequisite[] = meta?.prerequisites
      ? meta.prerequisites.map((p, idx) => ({
          id: `prereq_${idx + 1}`,
          label: p.label,
          ...(p.detail ? { detail: p.detail } : {}),
        }))
      : detail.currentVersion.prerequisites;

    const nextTitle = meta?.title ?? operation.title;
    const nextSummary = meta?.summary ?? operation.summary;
    const scan = scanOperationForSecrets({
      title: nextTitle,
      summary: nextSummary,
      variables: nextVariables,
      prerequisites: nextPrerequisites,
      steps: ordered,
    });
    if (scan.blockers.length) throw new AgentValidationError("Remove hardcoded secrets from the revision before saving it.");

    const draft = {
      title: payload.saveAsCopy ? `${nextTitle.slice(0, 142)} (revision draft)` : nextTitle,
      summary: nextSummary,
      domain: meta?.domain ?? operation.domain,
      tags: meta?.tags ?? (JSON.parse(operation.tagsJson) as string[]),
      difficulty: meta?.difficulty !== undefined ? meta.difficulty : operation.difficulty,
      estimatedMinutes: meta?.estimatedMinutes !== undefined ? meta.estimatedMinutes : operation.estimatedMinutes,
      visibility: "private" as const,
      status: payload.saveAsCopy ? ("draft" as const) : operation.status,
      allowForking: operation.allowForking,
      reviewCycleDays: operation.reviewCycleDays,
      changeSummary: "Revised privately via Panda",
      prerequisites: nextPrerequisites,
      variables: nextVariables,
      steps: ordered,
    };
    const saved = payload.saveAsCopy
      ? await this.operationService.createOperation(userId, draft)
      : await this.operationService.publishNewVersion(userId, operation.id, {
          ...draft,
          expectedEditVersion: operation.editVersion,
          projectId: operation.projectId,
          linkedHabitId: operation.linkedHabitId,
        });
    return {
      summary: payload.saveAsCopy
        ? `Saved a private revision draft of "${saved.operation.title}".`
        : `Updated private Operation "${saved.operation.title}".`,
      affectedDomains: ["operations", "sidebar"],
      beforeSnapshot: {
        versionNumber: operation.currentVersion,
        metadata: {
          title: operation.title,
          summary: operation.summary,
          domain: operation.domain,
          tags: JSON.parse(operation.tagsJson) as string[],
          difficulty: operation.difficulty,
          estimatedMinutes: operation.estimatedMinutes,
        },
        prerequisites: detail.currentVersion.prerequisites,
        variables: detail.currentVersion.variables,
        steps: detail.currentVersion.steps,
      },
      afterSnapshot: {
        operationId: saved.operation.id,
        editVersion: saved.operation.editVersion,
        createdCopy: payload.saveAsCopy,
      },
      createdEntityUrl: `/app/operations/${saved.operation.id}/edit`,
      affectedEntities: [{
        entityType: "operation",
        id: saved.operation.id,
        title: saved.operation.title,
        action: payload.saveAsCopy ? "created" : "updated",
      }],
      indexItems: [{
        entityType: "operation",
        entityId: saved.operation.id,
        title: saved.operation.title,
        content: [saved.operation.summary, ...ordered.map((step) => `${step.title}: ${step.bodyMarkdown}`)].join("\n"),
      }],
    };
  }

  private readMonthRoster(userId: string, yearMonth: string) {
    return this.database.select({ habitId: habitMonthRosters.habitId, createdAt: habitMonthRosters.createdAt })
      .from(habitMonthRosters)
      .where(and(eq(habitMonthRosters.userId, userId), eq(habitMonthRosters.yearMonth, yearMonth)))
      .orderBy(habitMonthRosters.habitId);
  }

  private readCreatedHabitRosters(userId: string, ids: string[]) {
    return this.database.select().from(habitMonthRosters)
      .where(and(eq(habitMonthRosters.userId, userId), inArray(habitMonthRosters.habitId, ids)))
      .orderBy(habitMonthRosters.yearMonth, habitMonthRosters.habitId);
  }

  private async readHabitLog(userId: string, habitId: string, dateKey: string) {
    const [row] = await this.database.select().from(habitLogs).where(and(
      eq(habitLogs.userId, userId), eq(habitLogs.habitId, habitId), eq(habitLogs.dateKey, dateKey),
    )).limit(1);
    return row ?? null;
  }

  private getReminderVersions(ids: string[]) {
    return this.database.select({ id: reminders.id, version: reminders.version, status: reminders.status }).from(reminders)
      .where(inArray(reminders.id, ids));
  }

  private async assertReminderVersions(userId: string, snapshots: Pick<ReminderRecord, "id" | "version">[] | Pick<ReminderRecord, "id" | "version" | "status">[]) {
    if (snapshots.length === 0) return;
    const current = await this.database.select({ id: reminders.id, version: reminders.version, status: reminders.status }).from(reminders)
      .where(and(eq(reminders.userId, userId), inArray(reminders.id, snapshots.map(({ id }) => id))));
    if (snapshots.some((item) => !current.some(({ id, version, status }) =>
      id === item.id && version === item.version && status !== "sent" &&
      ("status" in item ? status === item.status : status !== "cancelled")))) {
      throw new AgentConflictError("A reminder changed after approval.");
    }
  }

  private async assertNoteHasNoOperationReference(noteId: string) {
    const [reference] = await this.database.select({ noteId: operationReferenceNotes.noteId })
      .from(operationReferenceNotes).where(eq(operationReferenceNotes.noteId, noteId)).limit(1);
    if (reference) throw new AgentConflictError("An Operation now references this note.");
  }

  private async assertOnlyCreatedReminders(kind: "task" | "note", id: string, createdIds: string[]) {
    const target = kind === "task" ? reminders.taskId : reminders.noteId;
    const attached = await this.database.select({ id: reminders.id }).from(reminders).where(eq(target, id));
    if (attached.some((item) => !createdIds.includes(item.id))) {
      throw new AgentConflictError("A new reminder was added after approval.");
    }
  }

  private async assertOperationHasNoDependents(id: string) {
    const [dependent] = await this.database.select({ id: operations.id }).from(operations)
      .where(and(eq(operations.id, id), sql`(
        exists (select 1 from ${operationRuns} where ${operationRuns.operationId} = ${id})
        or exists (select 1 from ${operationStepFlags} where ${operationStepFlags.operationId} = ${id})
        or exists (select 1 from ${operationInvitations} where ${operationInvitations.operationId} = ${id})
        or exists (select 1 from ${tasks} where ${tasks.operationId} = ${id})
      )`)).limit(1);
    if (dependent) throw new AgentConflictError("This draft has new activity or linked records.");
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
    if (actionType === "workspace.bundle") {
      return undoWorkspaceBundle(this, userId, timezone, afterSnapshot);
    }
    const createdReminderIds = (afterSnapshot.createdReminderIds as string[] | undefined) ?? [];
    await this.assertReminderVersions(
      userId,
      (afterSnapshot.createdReminderVersions as Pick<ReminderRecord, "id" | "version" | "status">[] | undefined) ??
        createdReminderIds.map((id) => ({ id, version: 1 })),
    );

    if (
      actionType === "task.actions" ||
      actionType === "task.create" ||
      actionType === "task.update"
    ) {
      for (const task of (afterSnapshot.changedTasks as Array<{ id: string; updatedAt: number }> | undefined) ?? []) {
        const current = await this.getTaskForProposal(userId, task.id);
        if (current.updatedAt !== task.updatedAt) {
          throw new AgentConflictError("A task changed after approval. Undo would overwrite those edits.");
        }
      }

      const createdNotes = (afterSnapshot.createdNotes as Array<{ id: string; updatedAt: number }> | undefined) ?? [];
      for (const note of createdNotes) {
        const current = await this.getWritableNote(userId, note.id);
        if (current?.updatedAt !== note.updatedAt) {
          throw new AgentConflictError("A note changed after approval. Undo would overwrite those edits.");
        }
        await this.assertOnlyCreatedReminders("note", note.id, createdReminderIds);
        await this.assertNoteHasNoOperationReference(note.id);
        await this.noteService.deleteNote(userId, note.id);
      }

      for (const reminderId of createdReminderIds) {
        const [current] = await this.database.select({ status: reminders.status }).from(reminders)
          .where(and(eq(reminders.id, reminderId), eq(reminders.userId, userId))).limit(1);
        if (current?.status === "scheduled" || current?.status === "pending_far") {
          await this.reminderService.cancelReminder(userId, reminderId);
        }
      }

      const createdTaskIds = (afterSnapshot.createdTaskIds as string[] | undefined) ?? [];
      for (const taskId of createdTaskIds) {
        await this.assertOnlyCreatedReminders("task", taskId, createdReminderIds);
        const task = await this.getTaskForProposal(userId, taskId);
        if (task.habitId) throw new AgentConflictError("This task is linked to a habit. Undo would remove related work.");
        await this.taskService.deleteTask(userId, taskId);
      }

      const prevTasks = (beforeSnapshot.tasks as Array<typeof tasks.$inferSelect> | undefined) ?? [];
      const linked = afterSnapshot.linkedLogs as {
        habitId: string; dateKey: string; before: HabitLogRecord | null; after: HabitLogRecord | null;
      }[] | undefined;
      if (!linked && prevTasks.some((task) => task.userId === userId && task.habitId)) {
        throw new AgentConflictError("This action has no safe Undo snapshot for its linked habit.");
      }
      for (const log of linked ?? []) {
        const current = await this.readHabitLog(userId, log.habitId, log.dateKey);
        if (JSON.stringify(current) !== JSON.stringify(log.after)) {
          throw new AgentConflictError("A linked habit entry changed after approval.");
        }
      }
      for (const prev of [...prevTasks].reverse()) {
        await this.taskService.updateTask(userId, prev.id, {
          title: prev.title,
          description: prev.description,
          projectId: prev.projectId,
          status: prev.status,
          priority: prev.priority,
          dueAt: prev.dueAt,
          assigneeId: prev.assigneeId,
        });
      }
      for (const log of linked ?? []) {
        await this.database.delete(habitLogs).where(and(
          eq(habitLogs.userId, userId), eq(habitLogs.habitId, log.habitId), eq(habitLogs.dateKey, log.dateKey),
        ));
        if (log.before) await this.database.insert(habitLogs).values(log.before);
      }

      const reminderRepo = new DrizzleReminderRepository(this.database);
      const cancelledReminders = (beforeSnapshot.cancelledReminders as ReminderRecord[] | undefined) ?? [];
      for (const reminder of cancelledReminders) {
        if (reminder.remindAt <= Date.now()) continue;
        const current = await reminderRepo.getByIdForUser(reminder.id, userId);
        if (current?.status !== "cancelled" || current.version !== reminder.version + 1) {
          throw new AgentConflictError("A reminder changed after approval. Undo would overwrite those edits.");
        }
        const restored = await reminderRepo.updateWithVersion({
          reminderId: current.id,
          userId,
          expectedVersion: current.version,
          status: computeReminderHorizonStatus(reminder.remindAt),
          dispatchedAt: null,
        });
        if (!restored) throw new AgentConflictError("A reminder changed during undo.");
        if (restored.status === "scheduled") await this.reminderService.dispatchScheduledReminder(restored);
      }

      return {
        summary: "Reverted task changes.",
        affectedDomains: ["tasks", "today", "notes", "reminders", "projects", "sidebar"],
        indexItems: prevTasks.map((task) => ({
          entityType: "task", entityId: task.id, title: task.title, content: task.description ?? "",
        })),
        deletedIndexItems: [
          ...createdTaskIds.map((entityId) => ({ entityType: "task" as const, entityId })),
          ...createdNotes.map(({ id }) => ({ entityType: "note" as const, entityId: id })),
        ],
      };
    }

    if (actionType === "reminder.schedule") {
      for (const remId of createdReminderIds) {
        await this.reminderService.cancelReminder(userId, remId);
      }
      return {
        summary: "Cancelled scheduled reminder.",
        affectedDomains: ["reminders", "tasks", "notes", "sidebar"],
      };
    }

    if (actionType === "reminder.reschedule" || actionType === "reminder.cancel") {
      const prev = beforeSnapshot.reminder as {
        id: string;
        remindAt: number;
        timezone: string;
        status: ReminderRecord["status"];
        version: number;
      } | undefined;
      const reminderId = afterSnapshot.reminderId as string | undefined;
      const expectedVersion = afterSnapshot.version as number | undefined;
      if (!prev || !reminderId || !expectedVersion) {
        throw new AgentConflictError("This reminder action has no safe Undo snapshot.");
      }
      const reminderRepo = new DrizzleReminderRepository(this.database);
      const current = await reminderRepo.getByIdForUser(reminderId, userId);
      if (!current || current.version !== expectedVersion) {
        throw new AgentConflictError("The reminder changed after approval. Undo would overwrite those edits.");
      }
      if (prev.remindAt <= Date.now()) {
        throw new AgentConflictError("The previous reminder time has already passed.");
      }
      const restoredStatus = computeReminderHorizonStatus(prev.remindAt);
      const restored = await reminderRepo.updateWithVersion({
        reminderId: current.id,
        userId,
        expectedVersion: current.version,
        remindAt: prev.remindAt,
        timezone: prev.timezone,
        status: restoredStatus,
        dispatchedAt: null,
        sentAt: null,
      });
      if (!restored) throw new AgentConflictError("The reminder changed during undo.");
      if (restored.status === "scheduled") {
        await this.reminderService.dispatchScheduledReminder(restored);
      }
      return {
        summary: actionType === "reminder.cancel" ? "Restored cancelled reminder." : "Restored previous reminder time.",
        affectedDomains: ["reminders", "tasks", "notes", "sidebar"],
      };
    }

    if (actionType === "habit.create") {
      const habitId = afterSnapshot.createdHabitId as string | undefined;
      if (habitId) {
        const current = await this.getOwnedHabit(userId, habitId);
        if (typeof afterSnapshot.updatedAt === "number" && current.updatedAt !== afterSnapshot.updatedAt) {
          throw new AgentConflictError("The habit changed after approval. Undo would overwrite those edits.");
        }
        const [dependent] = await this.database.select({ id: habits.id }).from(habits)
          .where(and(eq(habits.id, habitId), sql`(
            exists (select 1 from ${habitLogs} where ${habitLogs.habitId} = ${habitId})
            or exists (select 1 from ${tasks} where ${tasks.habitId} = ${habitId})
            or exists (select 1 from ${operations} where ${operations.linkedHabitId} = ${habitId})
            or exists (select 1 from ${habitMonitorItems} where ${habitMonitorItems.habitId} = ${habitId})
            or exists (select 1 from ${habitComments} where ${habitComments.targetHabitId} = ${habitId})
          )`)).limit(1);
        if (dependent) throw new AgentConflictError("This habit already has check-ins or linked work.");
        await this.habitService.deleteHabit(userId, habitId);
      }
      return {
        summary: "Removed created habit.",
        affectedDomains: ["habits", "today", "projects", "sidebar"],
      };
    }

    if (actionType === "habit.update") {
      const prevHabit = beforeSnapshot.habit as {
        id: string;
        title: string;
        description: string | null;
        category: string | null;
        cadenceType: "daily" | "specific_days" | "weekly_target";
        scheduledDays: number[];
        weeklyTargetCount: number | null;
        preferredTime: string | null;
        energyNeed: "low" | "medium" | "high";
        place: "home" | "commute" | "work" | "anywhere";
        tags: string[];
        linkedProjectId: string | null;
        autoSyncDailyTask: boolean;
        isArchived: boolean;
      } | undefined;
      if (prevHabit) {
        const current = await this.getOwnedHabit(userId, prevHabit.id);
        if (typeof afterSnapshot.updatedAt === "number" && current.updatedAt !== afterSnapshot.updatedAt) {
          throw new AgentConflictError("The habit changed after approval. Undo would overwrite those edits.");
        }
        await this.habitService.updateHabit(userId, prevHabit.id, {
          title: prevHabit.title,
          description: prevHabit.description,
          category: prevHabit.category,
          cadenceType: prevHabit.cadenceType,
          scheduledDays: prevHabit.scheduledDays,
          weeklyTargetCount: prevHabit.weeklyTargetCount,
          preferredTime: prevHabit.preferredTime,
          energyNeed: prevHabit.energyNeed,
          place: prevHabit.place,
          tags: prevHabit.tags,
          linkedProjectId: prevHabit.linkedProjectId,
          autoSyncDailyTask: prevHabit.autoSyncDailyTask,
          isArchived: prevHabit.isArchived,
        });
      }
      return {
        summary: "Restored previous habit settings.",
        affectedDomains: ["habits", "today", "projects", "sidebar"],
      };
    }

    if (actionType === "note.create" || actionType === "note.update") {
      const noteId = afterSnapshot.createdNoteId ?? afterSnapshot.updatedNoteId;
      if (typeof noteId === "string" && typeof afterSnapshot.noteUpdatedAt === "number") {
        const current = await this.getWritableNote(userId, noteId);
        if (current?.updatedAt !== afterSnapshot.noteUpdatedAt) {
          throw new AgentConflictError("The note changed after approval. Undo would overwrite those edits.");
        }
      }
    }

    if (actionType === "note.create") {
      const noteId = afterSnapshot.createdNoteId as string | undefined;
      if (noteId) {
        await this.assertOnlyCreatedReminders("note", noteId, createdReminderIds);
        await this.assertNoteHasNoOperationReference(noteId);
        await this.noteService.deleteNote(userId, noteId);
      }
      return {
        summary: "Removed drafted note.",
        affectedDomains: ["notes", "reminders", "projects", "sidebar"],
        deletedIndexItems: noteId ? [{ entityType: "note", entityId: noteId }] : [],
      };
    }

    if (actionType === "note.update") {
      const prevNote = beforeSnapshot.note as
        | { id: string; title: string; content: string; tags?: string[]; projectId?: string | null; isPinned?: boolean }
        | undefined;
      if (prevNote) {
        const restored = await this.noteService.updateNote(userId, prevNote.id, {
            title: prevNote.title,
            content: prevNote.content,
            ...(prevNote.tags !== undefined ? { tags: prevNote.tags } : {}),
            ...(prevNote.projectId !== undefined ? { projectId: prevNote.projectId } : {}),
            ...(prevNote.isPinned !== undefined ? { isPinned: prevNote.isPinned } : {}),
        });
        return {
          summary: "Restored previous note content.",
          affectedDomains: restored.projectId ? ["notes", "projects"] : ["notes"],
          indexItems: [{ entityType: "note", entityId: restored.id, title: restored.title, content: restored.content }],
        };
      }
      return {
        summary: "Restored previous note content.",
        affectedDomains: ["notes"],
      };
    }

    if (actionType === "habit.check_in" || actionType === "habit.log") {
      const appliedLogs = (afterSnapshot.appliedLogs as HabitLogRecord[] | undefined) ?? [];
      if (appliedLogs.length > 0) {
        const currentLogs = await this.database.select().from(habitLogs)
          .where(and(eq(habitLogs.userId, userId), inArray(habitLogs.id, appliedLogs.map(({ id }) => id))));
        const currentById = new Map(currentLogs.map((log) => [log.id, log]));
        for (const applied of appliedLogs) {
          const current = currentById.get(applied.id);
          if (!current || current.loggedAt !== applied.loggedAt || current.status !== applied.status ||
            current.note !== applied.note || current.source !== applied.source || current.missReason !== applied.missReason) {
            throw new AgentConflictError("A habit entry changed after approval. Undo would overwrite those edits.");
          }
        }
      }
      const prevLogs =
        (beforeSnapshot.logs as Array<{
          habitId: string;
          dateKey: string;
          status: HabitLogStatus | null;
          note: string | null;
          missReason: HabitLogRecord["missReason"];
          source?: HabitLogRecord["source"];
        }>) ?? [];

      for (const prev of prevLogs) {
        await this.habitService.logHabitDay(userId, timezone, {
          habitId: prev.habitId,
          dateKey: prev.dateKey,
          status: prev.status,
          note: prev.note,
          source: prev.source ?? "manual",
          missReason: prev.missReason,
        });
      }

      const createdReminderTaskIds =
        (afterSnapshot.createdReminderTaskIds as string[]) ?? [];
      for (const taskId of createdReminderTaskIds) {
        const snapshot = (afterSnapshot.createdReminderTasks as { id: string; updatedAt: number }[] | undefined)
          ?.find(({ id }) => id === taskId);
        const current = await this.getTaskForProposal(userId, taskId);
        if (!snapshot || current.updatedAt !== snapshot.updatedAt || current.habitId) {
          throw new AgentConflictError("A habit reminder task changed after approval.");
        }
        await this.assertOnlyCreatedReminders("task", taskId, createdReminderIds);
        await this.taskService.deleteTask(userId, taskId);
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
      const archivedHabitIds =
        (afterSnapshot.archivedHabitIds as string[]) ?? [];
      const createdHabitIds =
        (afterSnapshot.createdHabitIds as string[]) ?? [];
      const tracked = afterSnapshot.trackedHabits as { id: string; updatedAt: number }[] | undefined;
      if (!targetYearMonth || !tracked ||
        JSON.stringify(await this.readMonthRoster(userId, targetYearMonth)) !== JSON.stringify(afterSnapshot.roster) ||
        JSON.stringify(await this.readCreatedHabitRosters(userId, createdHabitIds)) !== JSON.stringify(afterSnapshot.createdRosters)) {
        throw new AgentConflictError("The habit roster changed after approval or has no safe Undo snapshot.");
      }
      const current = await this.database.select({ id: habits.id, updatedAt: habits.updatedAt }).from(habits)
        .where(and(eq(habits.userId, userId), inArray(habits.id, tracked.map(({ id }) => id))));
      if (tracked.some((row) => !current.some(({ id, updatedAt }) => id === row.id && updatedAt === row.updatedAt))) {
        throw new AgentConflictError("A habit changed after approval.");
      }
      const [dependent] = await this.database.select({ id: habits.id }).from(habits)
        .where(and(inArray(habits.id, createdHabitIds), sql`(
          exists (select 1 from ${habitLogs} where ${habitLogs.habitId} = ${habits.id})
          or exists (select 1 from ${tasks} where ${tasks.habitId} = ${habits.id})
          or exists (select 1 from ${operations} where ${operations.linkedHabitId} = ${habits.id})
          or exists (select 1 from ${habitMonitorItems} where ${habitMonitorItems.habitId} = ${habits.id})
          or exists (select 1 from ${habitComments} where ${habitComments.targetHabitId} = ${habits.id})
        )`)).limit(1);
      if (dependent) throw new AgentConflictError("A new habit has check-ins or other linked work.");

      if (targetYearMonth) {
        const workspace = await this.habitService.getMonthWorkspace(userId, timezone, { yearMonth: targetYearMonth });
        if (workspace.monthLock.isLocked) throw new AgentConflictError("The target month is locked.");
        const priorMetadata = beforeSnapshot.priorHabitMetadata as { id: string; isArchived: boolean; startDate: string }[] | undefined;
        if (priorMetadata) {
          for (const { id, ...metadata } of priorMetadata) {
            await this.database.update(habits).set({ ...metadata, updatedAt: sql`max(${habits.updatedAt} + 1, ${Date.now()})` })
              .where(and(eq(habits.id, id), eq(habits.userId, userId),
                or(sql`${habits.isArchived} <> ${Number(metadata.isArchived)}`, sql`${habits.startDate} <> ${metadata.startDate}`)));
          }
        } else {
          for (const habitId of archivedHabitIds) await this.habitService.archiveHabit(userId, habitId, false);
        }
        const priorRoster = beforeSnapshot.priorRoster as Awaited<ReturnType<typeof this.readMonthRoster>>;
        await this.database.delete(habitMonthRosters)
          .where(and(eq(habitMonthRosters.userId, userId), eq(habitMonthRosters.yearMonth, targetYearMonth)));
        if (priorRoster.length) {
          await this.database.insert(habitMonthRosters).values(priorRoster.map((row) => ({
            ...row, userId, yearMonth: targetYearMonth,
          })));
        }
      }

      for (const habitId of createdHabitIds) {
        await this.habitService.deleteHabit(userId, habitId);
      }

      return {
        summary: "Reverted monthly habit rollover.",
        affectedDomains: ["habits", "today", "sidebar"],
      };
    }

    if (actionType === "project.create" || actionType === "project.update") {
      const project = await this.getOwnedProject(userId, afterSnapshot.projectId as string);
      if (project.updatedAt !== afterSnapshot.updatedAt) throw new AgentConflictError("The project changed after approval.");
      const service = new ProjectService({ database: this.database, reminderService: this.reminderService });
      if (actionType === "project.update") {
        await service.updateProject(project.id, userId, {
          name: beforeSnapshot.name as string, description: beforeSnapshot.description as string | null,
        });
      } else {
        const [dependent] = await this.database.select({ id: projects.id }).from(projects).where(and(eq(projects.id, project.id), sql`(
          exists (select 1 from ${tasks} where ${tasks.projectId} = ${project.id})
          or exists (select 1 from ${notes} where ${notes.projectId} = ${project.id})
          or exists (select 1 from ${operations} where ${operations.projectId} = ${project.id})
          or exists (select 1 from ${habits} where ${habits.linkedProjectId} = ${project.id})
          or (select count(*) from ${projectMembers} where ${projectMembers.projectId} = ${project.id}) > 1
          or exists (select 1 from ${projectInvitations} where ${projectInvitations.projectId} = ${project.id})
        )`)).limit(1);
        if (dependent) throw new AgentConflictError("This project has new records or members. Undo would remove their work.");
        await service.deleteProject(project.id, userId);
      }
      return { summary: "Undid the project change.", affectedDomains: ["projects", "sidebar"] };
    }

    if (actionType === "operation.revise_draft") {
      const operationId = afterSnapshot.operationId as string;
      const detail = await this.operationService.getOperationDetail(userId, operationId);
      if (detail.operation.editVersion !== afterSnapshot.editVersion ||
        !await this.canReviseOperationInPlace(userId, detail.operation)) {
        throw new AgentConflictError("The draft changed after approval. Undo would overwrite those edits.");
      }
      if (afterSnapshot.createdCopy) {
        await this.assertOperationHasNoDependents(operationId);
        await this.operationService.deleteOperation(userId, operationId);
        return { summary: "Undid the operation revision.", affectedDomains: ["operations", "sidebar"],
          deletedIndexItems: [{ entityType: "operation", entityId: operationId }] };
      } else {
        const prevMeta = beforeSnapshot.metadata as {
          title: string;
          summary: string;
          domain: typeof detail.operation.domain;
          tags: string[];
          difficulty: typeof detail.operation.difficulty;
          estimatedMinutes: number | null;
        } | undefined;
        const prevSteps = beforeSnapshot.steps as OperationStep[] | undefined;
        const prevVars = beforeSnapshot.variables as OperationVariable[] | undefined;
        const prevPrereqs = beforeSnapshot.prerequisites as OperationPrerequisite[] | undefined;
        const restored = prevMeta && prevSteps
          ? await this.operationService.publishNewVersion(userId, operationId, {
              title: prevMeta.title,
              summary: prevMeta.summary,
              domain: prevMeta.domain,
              tags: prevMeta.tags,
              difficulty: prevMeta.difficulty,
              estimatedMinutes: prevMeta.estimatedMinutes,
              visibility: detail.operation.visibility,
              status: detail.operation.status,
              allowForking: detail.operation.allowForking,
              reviewCycleDays: detail.operation.reviewCycleDays,
              changeSummary: "Undid Panda's revision",
              prerequisites: prevPrereqs ?? detail.currentVersion.prerequisites,
              variables: prevVars ?? detail.currentVersion.variables,
              steps: prevSteps,
              expectedEditVersion: detail.operation.editVersion,
              projectId: detail.operation.projectId,
              linkedHabitId: detail.operation.linkedHabitId,
            })
          : await this.operationService.rollbackToVersion(userId, operationId, {
              expectedEditVersion: detail.operation.editVersion,
              targetVersionNumber: beforeSnapshot.versionNumber as number,
              changeSummary: "Undid Panda's revision",
            });
        return { summary: "Undid the operation revision.", affectedDomains: ["operations", "sidebar"],
          indexItems: [{ entityType: "operation", entityId: operationId, title: restored.operation.title, content: restored.operation.summary }] };
      }
    }

    if (actionType === "operation.create_draft") {
      const opId = afterSnapshot.createdOperationId as string | undefined;
      if (opId) {
        const { operation } = await this.operationService.getOperationDetail(userId, opId);
        if (operation.editVersion !== (afterSnapshot.editVersion ?? 1) ||
          !await this.canReviseOperationInPlace(userId, operation)) {
          throw new AgentConflictError("The draft changed after approval. Undo would remove those edits.");
        }
        await this.assertOperationHasNoDependents(opId);
        await this.operationService.deleteOperation(userId, opId);
      }
      return {
        summary: "Deleted private operation draft.",
        affectedDomains: ["operations", "sidebar"],
        deletedIndexItems: opId ? [{ entityType: "operation", entityId: opId }] : [],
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
