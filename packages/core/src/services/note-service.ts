import {
  assertProjectRole,
  createDrizzleMembershipLookup,
  type ProjectMembershipLookup,
} from "@repo/core/dal/authorization";
import {
  ForbiddenError,
  NotFoundError,
  ConcurrencyConflictError,
  ValidationError,
} from "@repo/core/dal/errors";
import {
  DrizzleNoteRepository,
  type NoteAuthMetadata,
  type NoteRepository,
} from "@repo/core/dal/note-repository";
import {
  DrizzleProjectRepository,
  type ProjectRepository,
} from "@repo/core/dal/project-repository";
import {
  DrizzleReminderRepository,
  type ReminderRepository,
} from "@repo/core/dal/reminder-repository";
import { db, withDbRetry, type AppDatabase, type DbExecutor } from "@repo/db";
import type { NoteRecord, ReminderRecord } from "@repo/db/schema";
import { defaultEventBus, type EventBus } from "@repo/core/providers/event-bus";
import {
  buildCancelledReminderEvent,
  ReminderService,
} from "./reminder-service";

export interface CreateNoteInput {
  title: string;
  content?: string;
  tags?: string[];
  isPinned?: boolean;
  projectId?: string | null;
  remindAt?: number | null;
  timezone?: string;
}

export interface UpdateNoteInput {
  expectedUpdatedAt?: number;
  title?: string;
  content?: string;
  tags?: string[];
  isPinned?: boolean;
  projectId?: string | null;
}

export interface NoteServiceDeps {
  database?: AppDatabase;
  notes?: NoteRepository;
  reminders?: ReminderRepository;
  projects?: ProjectRepository;
  membershipLookup?: ProjectMembershipLookup;
  reminderService?: ReminderService;
  eventBus?: EventBus;
}

export class NoteService {
  private readonly database: AppDatabase;
  private readonly notes: NoteRepository;
  private readonly reminders: ReminderRepository;
  private readonly projects: ProjectRepository;
  private readonly membershipLookup: ProjectMembershipLookup;
  private readonly reminderService: ReminderService;
  private readonly eventBus: EventBus;

  constructor(deps: NoteServiceDeps = {}) {
    this.database = deps.database ?? db;
    this.notes = deps.notes ?? new DrizzleNoteRepository(this.database);
    this.reminders = deps.reminders ?? new DrizzleReminderRepository(this.database);
    this.projects = deps.projects ?? new DrizzleProjectRepository(this.database);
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

  private async assertCanMutateNote(
    note: Pick<NoteAuthMetadata, "userId" | "projectId">,
    userId: string,
    executor?: DbExecutor
  ): Promise<void> {
    if (note.projectId) {
      await assertProjectRole(
        note.projectId,
        userId,
        ["owner", "editor"],
        this.membershipLookup,
        executor
      );
      return;
    }

    if (note.userId !== userId) {
      throw new ForbiddenError();
    }
  }

  async createNote(
    userId: string,
    input: CreateNoteInput
  ): Promise<{ note: NoteRecord; reminder: ReminderRecord | null }> {
    const title = input.title.trim();
    if (!title) {
      throw new ValidationError("Note title cannot be empty.");
    }

    const { note, reminder, shouldDispatch } = await withDbRetry(() =>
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

        const createdNote = await this.notes.create(
          {
            userId,
            title,
            content: input.content ?? "",
            tags: input.tags ?? [],
            isPinned: input.isPinned ?? false,
            projectId: input.projectId ?? null,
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
              noteId: createdNote.id,
              taskId: null,
              remindAt: input.remindAt,
              timezone: input.timezone ?? "UTC",
            }
          );
          createdReminder = attached.reminder;
          dispatchReminder = attached.shouldDispatch;
        }

        if (createdNote.projectId) {
          await this.projects.recordActivity(
            {
              projectId: createdNote.projectId,
              actorId: userId,
              action: "note.created",
              entityType: "note",
              entityId: createdNote.id,
              metadata: { title: createdNote.title },
            },
            tx
          );
        }

        return {
          note: createdNote,
          reminder: createdReminder,
          shouldDispatch: dispatchReminder,
        };
      })
    );

    if (reminder && shouldDispatch) {
      await this.reminderService.dispatchScheduledReminder(reminder);
    }

    return { note, reminder };
  }

  async updateNote(
    userId: string,
    noteId: string,
    input: UpdateNoteInput
  ): Promise<NoteRecord> {
    if (input.title !== undefined && !input.title.trim()) {
      throw new ValidationError("Note title cannot be empty.");
    }

    return withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const existing = await this.notes.getAuthMetadata(noteId, tx);
        if (!existing) {
          throw new NotFoundError("Note not found.");
        }
        await this.assertCanMutateNote(existing, userId, tx);
        if (input.expectedUpdatedAt !== undefined && existing.updatedAt !== input.expectedUpdatedAt) {
          throw new ConcurrencyConflictError("The note changed. Reopen it to review the latest version.");
        }

        if (input.projectId && input.projectId !== existing.projectId) {
          await assertProjectRole(
            input.projectId,
            userId,
            ["owner", "editor"],
            this.membershipLookup,
            tx
          );
        }

        const patch = {
          expectedUpdatedAt: input.expectedUpdatedAt,
          ...(input.title !== undefined ? { title: input.title.trim() } : {}),
          ...(input.content !== undefined ? { content: input.content } : {}),
          ...(input.tags !== undefined ? { tags: input.tags } : {}),
          ...(input.isPinned !== undefined ? { isPinned: input.isPinned } : {}),
          ...(input.projectId !== undefined
            ? { projectId: input.projectId }
            : {}),
        };

        const updated = existing.projectId
          ? await this.notes.updateProjectNote(
              noteId,
              existing.projectId,
              patch,
              tx
            )
          : await this.notes.updatePersonalNote(noteId, userId, patch, tx);

        if (!updated) {
          if (input.expectedUpdatedAt !== undefined) throw new ConcurrencyConflictError("The note changed. Reopen it to review the latest version.");
          throw new NotFoundError("Note not found.");
        }

        if (updated.projectId) {
          await this.projects.recordActivity(
            {
              projectId: updated.projectId,
              actorId: userId,
              action: "note.updated",
              entityType: "note",
              entityId: updated.id,
              metadata: { title: updated.title },
            },
            tx
          );
        }

        return updated;
      })
    );
  }

  async togglePin(userId: string, noteId: string): Promise<NoteRecord> {
    const updated = await withDbRetry(() =>
      this.notes.togglePinForEditor(noteId, userId)
    );
    if (updated) return updated;
    if (await this.notes.getAuthMetadata(noteId)) throw new ForbiddenError();
    throw new NotFoundError("Note not found.");
  }

  async deleteNote(userId: string, noteId: string): Promise<void> {
    const cancelledEvents = await withDbRetry(() =>
      this.database.transaction(async (tx) => {
        const existing = await this.notes.getAuthMetadata(noteId, tx);
        if (!existing) {
          throw new NotFoundError("Note not found.");
        }
        await this.assertCanMutateNote(existing, userId, tx);

        // Collect ALL active scheduled reminders across all users BEFORE cascade delete
        const activeScheduled =
          await this.reminders.findActiveScheduledForNote(noteId, tx);

        const deleted = existing.projectId
          ? await this.notes.deleteProjectNote(noteId, existing.projectId, tx)
          : await this.notes.deletePersonalNote(noteId, userId, tx);

        if (!deleted) {
          throw new NotFoundError("Note not found.");
        }

        if (existing.projectId) {
          await this.projects.recordActivity(
            {
              projectId: existing.projectId,
              actorId: userId,
              action: "note.deleted",
              entityType: "note",
              entityId: noteId,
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

export const noteService = new NoteService();
