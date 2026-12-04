import {
  generatePositionBetween,
  MAX_POSITION_KEY_LENGTH,
} from "@repo/core/lib/fractional-index";
import {
  assertProjectRole,
  createDrizzleMembershipLookup,
  type ProjectMembershipLookup,
} from "@repo/core/dal/authorization";
import {
  ForbiddenError,
  MonthLockedError,
  NotFoundError,
  ConcurrencyConflictError,
  ValidationError,
} from "@repo/core/dal/errors";
import {
  DrizzleHabitRepository,
  type HabitRepository,
} from "@repo/core/dal/habits";
import {
  DrizzleProjectRepository,
  type ProjectRepository,
} from "@repo/core/dal/project-repository";
import {
  DrizzleReminderRepository,
  type ReminderRepository,
} from "@repo/core/dal/reminder-repository";
import {
  DrizzleTaskRepository,
  type TaskAuthMetadata,
  type TaskRepository,
  type TaskScope,
} from "@repo/core/dal/task-repository";
import {
  DrizzleUserRepository,
  type UserRepository,
} from "@repo/core/dal/user-repository";
import { db, withDbRetry, type AppDatabase, type DbExecutor } from "@repo/db";
import type {
  ReminderRecord,
  TaskPriority,
  TaskRecord,
  TaskStatus,
} from "@repo/db/schema";
import {
  buildMonthCalendar,
  computeIsBackfilledLate,
  getLocalDateKey,
} from "@repo/core/domain/habit-analytics";
import { evaluateMonthLockState } from "@repo/core/domain/habit-month-lock";
import {
  defaultEventBus,
  type AppDomainEvent,
  type EventBus,
} from "@repo/core/providers/event-bus";
import {
  buildCancelledReminderEvent,
  ReminderService,
} from "./reminder-service";

export interface CreateTaskInput {
  title: string;
  description?: string | null;
  priority?: TaskPriority;
  dueAt?: number | null;
  projectId?: string | null;
  assigneeId?: string | null;
  remindAt?: number | null;
  timezone?: string;
}

export interface UpdateTaskInput {
  expectedUpdatedAt?: number;
  title?: string;
  description?: string | null;
  status?: TaskStatus;
  priority?: TaskPriority;
  dueAt?: number | null;
  projectId?: string | null;
  assigneeId?: string | null;
}

export interface TaskServiceDeps {
  database?: AppDatabase;
  tasks?: TaskRepository;
  reminders?: ReminderRepository;
  projects?: ProjectRepository;
  habits?: HabitRepository;
  users?: UserRepository;
  membershipLookup?: ProjectMembershipLookup;
  reminderService?: ReminderService;
  eventBus?: EventBus;
  now?: () => number;
}

export class TaskService {
  private readonly database: AppDatabase;
  private readonly tasks: TaskRepository;
  private readonly reminders: ReminderRepository;
  private readonly projects: ProjectRepository;
  private readonly habits: HabitRepository;
  private readonly users: UserRepository;
  private readonly membershipLookup: ProjectMembershipLookup;
  private readonly reminderService: ReminderService;
  private readonly eventBus: EventBus;
  private readonly now: () => number;

  constructor(deps: TaskServiceDeps = {}) {
    this.database = deps.database ?? db;
    this.now = deps.now ?? (() => Date.now());
    this.tasks = deps.tasks ?? new DrizzleTaskRepository(this.database);
    this.reminders = deps.reminders ?? new DrizzleReminderRepository(this.database);
    this.projects = deps.projects ?? new DrizzleProjectRepository(this.database);
    this.habits = deps.habits ?? new DrizzleHabitRepository(this.database);
    this.users = deps.users ?? new DrizzleUserRepository(this.database);
    this.membershipLookup =
      deps.membershipLookup ?? createDrizzleMembershipLookup(this.database);
    this.eventBus = deps.eventBus ?? defaultEventBus;
    this.reminderService =
      deps.reminderService ??
      new ReminderService({
        database: this.database,
        reminders: this.reminders,
        eventBus: this.eventBus,
      });
  }

  /**
   * Synchronizes a task's linked habit log inside the active SQLite transaction
   * whenever a task owned by `userId` transitions into or out of `'done'`.
   */
  private async syncHabitLogInTransaction(
    tx: DbExecutor,
    params: {
      userId: string;
      existing: Pick<
        TaskAuthMetadata,
        "userId" | "habitId" | "habitDateKey" | "status"
      >;
      nextStatus: TaskStatus;
      nowMs: number;
      timezone?: string;
    }
  ): Promise<void> {
    const { existing, userId, nextStatus, nowMs } = params;
    if (
      !existing.habitId ||
      !existing.habitDateKey ||
      existing.userId !== userId
    ) {
      return;
    }

    const habit = await this.habits.getHabitForUser(userId, existing.habitId, tx);
    if (!habit) {
      return;
    }

    const tz =
      params.timezone ??
      (await this.users.getById(userId, tx))?.timezone ??
      "UTC";
    const yearMonth = existing.habitDateKey.slice(0, 7);
    const todayDateKey = getLocalDateKey(nowMs, tz);
    const settings = await this.habits.getOrCreateSettings(userId, tx);
    const lockRow = await this.habits.getMonthLock(userId, yearMonth, tx);
    const lockState = evaluateMonthLockState({
      yearMonth,
      todayDateKey,
      nowMs,
      settings,
      lockRow,
    });
    if (lockState.isLocked) {
      const monthLabel = buildMonthCalendar(yearMonth, 1).monthLabel;
      const reason =
        lockState.phase === "locked_manual" ? "locked_manual" : "locked_auto";
      throw new MonthLockedError({
        yearMonth,
        reason,
        message:
          reason === "locked_manual"
            ? `${monthLabel} is locked and read-only. Unlock it first to change tasks linked to habits in that month.`
            : `${monthLabel} auto-locked after your ${lockState.graceDays}-day grace window. Unlock it first to change tasks linked to habits in that month.`,
      });
    }

    if (nextStatus === "done") {
      const existingLog = await this.habits.getLogForHabitDay(
        userId,
        habit.id,
        existing.habitDateKey,
        tx
      );
      const isBackfilledLate = computeIsBackfilledLate(
        existing.habitDateKey,
        nowMs,
        tz
      );
      await this.habits.upsertLog(
        {
          habitId: habit.id,
          userId,
          dateKey: existing.habitDateKey,
          status: "done",
          note: existingLog?.note ?? null,
          loggedAt: nowMs,
          isBackfilledLate,
        },
        tx
      );
    } else if (
      existing.status === "done" &&
      (nextStatus === "todo" || nextStatus === "in_progress")
    ) {
      await this.habits.deleteLogForUser(
        userId,
        habit.id,
        existing.habitDateKey,
        tx
      );
    }
  }

  private async assertCanMutateTask(
    task: Pick<TaskAuthMetadata, "userId" | "projectId">,
    userId: string,
    executor?: DbExecutor
  ): Promise<void> {
    if (task.projectId) {
      await assertProjectRole(
        task.projectId,
        userId,
        ["owner", "editor"],
        this.membershipLookup,
        executor
      );
      return;
    }

    if (task.userId !== userId) {
      throw new ForbiddenError();
    }
  }

  private async validateAssignee(
    projectId: string | null | undefined,
    assigneeId: string | null | undefined,
    executor?: DbExecutor
  ): Promise<void> {
    if (!assigneeId) return;
    if (!projectId) {
      throw new ValidationError(
        "Assignees can only be set on tasks belonging to a project."
      );
    }
    const member = await this.membershipLookup.findMembership(
      projectId,
      assigneeId,
      executor
    );
    if (!member) {
      throw new ValidationError("Assignee must be a member of this project.");
    }
  }

  private taskScope(
    userId: string,
    projectId: string | null | undefined
  ): TaskScope {
    return projectId
      ? { kind: "project", projectId }
      : { kind: "personal", userId };
  }

  async createTask(
    userId: string,
    input: CreateTaskInput
  ): Promise<{ task: TaskRecord; reminder: ReminderRecord | null }> {
    const title = input.title.trim();
    if (!title) {
      throw new ValidationError("Task title cannot be empty.");
    }

    const { task, reminder, shouldDispatch } = await withDbRetry(() =>
      this.database.transaction(async (tx) => {
        if (input.projectId) {
          await assertProjectRole(
            input.projectId,
            userId,
            ["owner", "editor"],
            this.membershipLookup,
            tx
          );
        }
        await this.validateAssignee(input.projectId, input.assigneeId, tx);

        const scope = this.taskScope(userId, input.projectId);
        const lastPos = await this.tasks.getLastPositionForScope(scope, tx);
        let position = generatePositionBetween(lastPos, null);

        if (position.length > MAX_POSITION_KEY_LENGTH) {
          await this.tasks.rebalancePositions(scope, tx);
          const refreshedLast = await this.tasks.getLastPositionForScope(
            scope,
            tx
          );
          position = generatePositionBetween(refreshedLast, null);
        }

        const createdTask = await this.tasks.create(
          {
            userId,
            projectId: input.projectId ?? null,
            assigneeId: input.assigneeId ?? null,
            title,
            description: input.description?.trim() || null,
            priority: input.priority ?? "none",
            dueAt: input.dueAt ?? null,
            position,
          },
          tx
        );

        let createdReminder: ReminderRecord | null = null;
        let dispatchReminder = false;

        if (input.remindAt !== undefined && input.remindAt !== null) {
          const attached = await this.reminderService.createInTransaction(
            tx,
            userId,
            {
              taskId: createdTask.id,
              noteId: null,
              remindAt: input.remindAt,
              timezone: input.timezone ?? "UTC",
            }
          );
          createdReminder = attached.reminder;
          dispatchReminder = attached.shouldDispatch;
        }

        if (createdTask.projectId) {
          await this.projects.recordActivity(
            {
              projectId: createdTask.projectId,
              actorId: userId,
              action: "task.created",
              entityType: "task",
              entityId: createdTask.id,
              metadata: { title: createdTask.title },
            },
            tx
          );
        }

        return {
          task: createdTask,
          reminder: createdReminder,
          shouldDispatch: dispatchReminder,
        };
      })
    );

    if (reminder && shouldDispatch) {
      await this.reminderService.dispatchScheduledReminder(reminder);
    }

    return { task, reminder };
  }

  async toggleTaskStatus(
    userId: string,
    taskId: string,
    nextStatus: TaskStatus,
    options: { cancelPendingReminders?: boolean; timezone?: string } = {}
  ): Promise<{ task: TaskRecord; cancelledReminderCount: number }> {
    const cancelPendingReminders = options.cancelPendingReminders ?? true;

    const { updatedTask, cancelledEvents } = await withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const existing = await this.tasks.getAuthMetadata(taskId, tx);
        if (!existing) {
          throw new NotFoundError("Task not found.");
        }
        await this.assertCanMutateTask(existing, userId, tx);

        const nowMs = this.now();
        const completedAt = nextStatus === "done" ? nowMs : null;
        const updated = existing.projectId
          ? await this.tasks.updateProjectTask(
              taskId,
              existing.projectId,
              { status: nextStatus, completedAt },
              tx
            )
          : await this.tasks.updatePersonalTask(
              taskId,
              userId,
              { status: nextStatus, completedAt },
              tx
            );

        if (!updated) {
          throw new NotFoundError("Task not found.");
        }

        // Bidirectional ACID Task -> Habit log synchronization
        await this.syncHabitLogInTransaction(tx, {
          userId,
          existing,
          nextStatus,
          nowMs,
          timezone: options.timezone,
        });

        const events: AppDomainEvent[] = [];

        if (
          cancelPendingReminders &&
          (nextStatus === "done" || nextStatus === "archived")
        ) {
          const cancelled = await this.reminders.cancelActiveForTarget(
            {
              userId,
              taskId,
            },
            tx
          );

          for (const row of cancelled) {
            events.push(
              buildCancelledReminderEvent({
                reminderId: row.id,
                userId: row.userId,
                version: row.version,
              })
            );
          }
        }

        if (updated.projectId) {
          await this.projects.recordActivity(
            {
              projectId: updated.projectId,
              actorId: userId,
              action:
                nextStatus === "done" ? "task.completed" : "task.reopened",
              entityType: "task",
              entityId: updated.id,
              metadata: { title: updated.title, status: nextStatus },
            },
            tx
          );
        }

        return { updatedTask: updated, cancelledEvents: events };
      })
    );

    if (cancelledEvents.length > 0) {
      await this.reminderService.emitControlEventsSafely(cancelledEvents);
    }

    return {
      task: updatedTask,
      cancelledReminderCount: cancelledEvents.length,
    };
  }

  async updateTask(
    userId: string,
    taskId: string,
    input: UpdateTaskInput,
    options: { timezone?: string } = {}
  ): Promise<TaskRecord> {
    if (input.title !== undefined && !input.title.trim()) {
      throw new ValidationError("Task title cannot be empty.");
    }

    const { updatedTask, cancelledEvents } = await withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const existing = await this.tasks.getAuthMetadata(taskId, tx);
        if (!existing) {
          throw new NotFoundError("Task not found.");
        }
        await this.assertCanMutateTask(existing, userId, tx);
        if (input.expectedUpdatedAt !== undefined && existing.updatedAt !== input.expectedUpdatedAt) {
          throw new ConcurrencyConflictError("The task changed. Reopen it to review the latest version.");
        }

        const targetProjectId =
          input.projectId !== undefined ? input.projectId : existing.projectId;
        if (input.projectId && input.projectId !== existing.projectId) {
          await assertProjectRole(
            input.projectId,
            userId,
            ["owner", "editor"],
            this.membershipLookup,
            tx
          );
        }
        if (input.assigneeId !== undefined) {
          await this.validateAssignee(targetProjectId, input.assigneeId, tx);
        }

        const nowMs = this.now();
        const completedAt =
          input.status !== undefined
            ? input.status === "done"
              ? existing.completedAt ?? nowMs
              : null
            : undefined;

        const patch = {
          expectedUpdatedAt: input.expectedUpdatedAt,
          ...(input.title !== undefined ? { title: input.title.trim() } : {}),
          ...(input.description !== undefined
            ? { description: input.description }
            : {}),
          ...(input.status !== undefined ? { status: input.status } : {}),
          ...(completedAt !== undefined ? { completedAt } : {}),
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
          ...(input.dueAt !== undefined ? { dueAt: input.dueAt } : {}),
          ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
          ...(input.projectId !== undefined &&
          targetProjectId !== existing.projectId &&
          input.assigneeId === undefined
            ? { assigneeId: null }
            : {}),
          ...(input.assigneeId !== undefined ? { assigneeId: input.assigneeId } : {}),
        };

        const updated = existing.projectId
          ? await this.tasks.updateProjectTask(
              taskId,
              existing.projectId,
              patch,
              tx
            )
          : await this.tasks.updatePersonalTask(taskId, userId, patch, tx);

        if (!updated) {
          if (input.expectedUpdatedAt !== undefined) throw new ConcurrencyConflictError("The task changed. Reopen it to review the latest version.");
          throw new NotFoundError("Task not found.");
        }

        if (input.status !== undefined && input.status !== existing.status) {
          await this.syncHabitLogInTransaction(tx, {
            userId,
            existing,
            nextStatus: input.status,
            nowMs,
            timezone: options.timezone,
          });
        }

        const events: AppDomainEvent[] = [];
        if (input.status === "done" || input.status === "archived") {
          const cancelled = await this.reminders.cancelActiveForTarget(
            { userId, taskId },
            tx
          );
          for (const row of cancelled) {
            events.push(
              buildCancelledReminderEvent({
                reminderId: row.id,
                userId: row.userId,
                version: row.version,
              })
            );
          }
        }

        if (updated.projectId) {
          const assigneeChanged =
            input.assigneeId !== undefined &&
            input.assigneeId !== existing.assigneeId;
          await this.projects.recordActivity(
            {
              projectId: updated.projectId,
              actorId: userId,
              action: assigneeChanged ? "task.assigned" : "task.updated",
              entityType: "task",
              entityId: updated.id,
              metadata: {
                title: updated.title,
                ...(assigneeChanged ? { assigneeId: updated.assigneeId } : {}),
              },
            },
            tx
          );
        }

        return { updatedTask: updated, cancelledEvents: events };
      })
    );

    if (cancelledEvents.length > 0) {
      await this.reminderService.emitControlEventsSafely(cancelledEvents);
    }

    return updatedTask;
  }

  async reorderTask(
    userId: string,
    taskId: string,
    bounds: { prevPosition?: string | null; nextPosition?: string | null }
  ): Promise<TaskRecord> {
    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const existing = await this.tasks.getAuthMetadata(taskId, tx);
        if (!existing) {
          throw new NotFoundError("Task not found.");
        }
        await this.assertCanMutateTask(existing, userId, tx);

        const nextPosition = generatePositionBetween(
          bounds.prevPosition ?? null,
          bounds.nextPosition ?? null
        );
        const updated = existing.projectId
          ? await this.tasks.updateProjectTask(
              taskId,
              existing.projectId,
              { position: nextPosition },
              tx
            )
          : await this.tasks.updatePersonalTask(
              taskId,
              userId,
              { position: nextPosition },
              tx
            );

        if (!updated) {
          throw new NotFoundError("Task not found.");
        }

        // Trigger transactional keyspace rebalancing whenever fractional keys grow beyond 32 chars
        if (nextPosition.length > MAX_POSITION_KEY_LENGTH) {
          const scope = this.taskScope(userId, existing.projectId);
          await this.tasks.rebalancePositions(scope, tx);

          const refreshed = existing.projectId
            ? await this.tasks.updateProjectTask(
                taskId,
                existing.projectId,
                {},
                tx
              )
            : await this.tasks.updatePersonalTask(taskId, userId, {}, tx);

          if (refreshed) {
            return refreshed;
          }
        }

        return updated;
      })
    );
  }

  async deleteTask(userId: string, taskId: string): Promise<void> {
    const cancelledEvents = await withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const existing = await this.tasks.getAuthMetadata(taskId, tx);
        if (!existing) {
          throw new NotFoundError("Task not found.");
        }
        await this.assertCanMutateTask(existing, userId, tx);

        // Collect ALL active scheduled reminders across all users BEFORE cascade delete
        const activeScheduled =
          await this.reminders.findActiveScheduledForTask(taskId, tx);

        const deleted = existing.projectId
          ? await this.tasks.deleteProjectTask(taskId, existing.projectId, tx)
          : await this.tasks.deletePersonalTask(taskId, userId, tx);

        if (!deleted) {
          throw new NotFoundError("Task not found.");
        }

        if (existing.projectId) {
          await this.projects.recordActivity(
            {
              projectId: existing.projectId,
              actorId: userId,
              action: "task.deleted",
              entityType: "task",
              entityId: taskId,
              metadata: { title: existing.title },
            },
            tx
          );
        }

        return activeScheduled.map((row) =>
          buildCancelledReminderEvent({
            reminderId: row.id,
            userId: row.userId,
            version: row.version,
          })
        );
      })
    );

    if (cancelledEvents.length > 0) {
      await this.reminderService.emitControlEventsSafely(cancelledEvents);
    }
  }
}

export const taskService = new TaskService();
