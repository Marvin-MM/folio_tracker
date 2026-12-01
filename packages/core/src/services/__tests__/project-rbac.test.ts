import { MIGRATIONS_DIR } from "@repo/db/migrations";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDrizzleMembershipLookup } from "@repo/core/dal/authorization";
import { ForbiddenError } from "@repo/core/dal/errors";
import { DrizzleNoteRepository } from "@repo/core/dal/note-repository";
import { DrizzleProjectRepository } from "@repo/core/dal/project-repository";
import { DrizzleReminderRepository } from "@repo/core/dal/reminder-repository";
import { DrizzleTaskRepository } from "@repo/core/dal/task-repository";
import { DrizzleUserRepository } from "@repo/core/dal/user-repository";
import { createDbConnection, type DbConnection } from "@repo/db/client";
import { users } from "@repo/db/schema";
import { InMemoryEventBus } from "@repo/core/providers/event-bus";
import { InMemoryRateLimiter } from "@repo/core/providers/redis/rate-limiter";
import { NoteService } from "@repo/core/services/note-service";
import { ProjectInviteService } from "@repo/core/services/project-invite-service";
import { ProjectService } from "@repo/core/services/project-service";
import { ReminderService } from "@repo/core/services/reminder-service";
import { TaskService } from "@repo/core/services/task-service";

describe("Shared Projects RBAC Matrix (direct-Turso owner / editor / viewer / outsider)", () => {
  let tempDir: string;
  let conn: DbConnection;

  let ownerId: string;
  let editorId: string;
  let viewerId: string;
  let outsiderId: string;
  let projectId: string;

  let projectSvc: ProjectService;
  let inviteSvc: ProjectInviteService;
  let taskSvc: TaskService;
  let noteSvc: NoteService;
  let reminderSvc: ReminderService;

  beforeAll(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), "folio-rbac-test-"));
    conn = createDbConnection({ url: `file:${path.join(tempDir, "test.db")}` });
    await migrate(conn.db, {
      migrationsFolder: MIGRATIONS_DIR,
    });
    await conn.enableForeignKeys();

    const inserted = await conn.db
      .insert(users)
      .values([
        { name: "Owner User", email: "owner@rbac.test", emailVerified: true },
        { name: "Editor User", email: "editor@rbac.test", emailVerified: true },
        { name: "Viewer User", email: "viewer@rbac.test", emailVerified: true },
        {
          name: "Outsider User",
          email: "outsider@rbac.test",
          emailVerified: true,
        },
      ])
      .returning();

    ownerId = inserted[0]!.id;
    editorId = inserted[1]!.id;
    viewerId = inserted[2]!.id;
    outsiderId = inserted[3]!.id;

    const projectRepo = new DrizzleProjectRepository(conn.db);
    const taskRepo = new DrizzleTaskRepository(conn.db);
    const noteRepo = new DrizzleNoteRepository(conn.db);
    const remRepo = new DrizzleReminderRepository(conn.db);
    const userRepo = new DrizzleUserRepository(conn.db);
    const lookup = createDrizzleMembershipLookup(conn.db);
    const bus = new InMemoryEventBus();

    projectSvc = new ProjectService({
      database: conn.db,
      projects: projectRepo,
      reminders: remRepo,
      membershipLookup: lookup,
      eventBus: bus,
    });

    inviteSvc = new ProjectInviteService({
      database: conn.db,
      projects: projectRepo,
      users: userRepo,
      membershipLookup: lookup,
      rateLimiter: new InMemoryRateLimiter(),
      eventBus: bus,
    });

    reminderSvc = new ReminderService({
      database: conn.db,
      reminders: remRepo,
      eventBus: bus,
    });

    taskSvc = new TaskService({
      database: conn.db,
      tasks: taskRepo,
      reminders: remRepo,
      projects: projectRepo,
      membershipLookup: lookup,
      reminderService: reminderSvc,
      eventBus: bus,
    });

    noteSvc = new NoteService({
      database: conn.db,
      notes: noteRepo,
      reminders: remRepo,
      projects: projectRepo,
      membershipLookup: lookup,
      reminderService: reminderSvc,
      eventBus: bus,
    });

    const project = await projectSvc.createProject(ownerId, {
      name: "Shared Engineering Roadmap",
    });
    projectId = project.id;

    await projectRepo.addMember({ projectId, userId: editorId, role: "editor" });
    await projectRepo.addMember({ projectId, userId: viewerId, role: "viewer" });
  });

  afterAll(() => {
    conn.client.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("enforces owner/editor/viewer/outsider permissions on project tasks, notes, settings, and invites", async () => {
    // Owner and Editor can create & mutate project tasks and notes
    const { task: ownerTask } = await taskSvc.createTask(ownerId, {
      projectId,
      title: "Finalize Q4 architecture",
      assigneeId: editorId,
    });

    const { task: editorTask } = await taskSvc.createTask(editorId, {
      projectId,
      title: "Write API integration specs",
    });

    const { note: editorNote } = await noteSvc.createNote(editorId, {
      projectId,
      title: "Release checklist",
      content: "- Run migrations\n- Verify health endpoint",
    });

    // Two accepted toggles must both apply, even when their requests overlap.
    const pins = await Promise.all([
      noteSvc.togglePin(ownerId, editorNote.id),
      noteSvc.togglePin(editorId, editorNote.id),
    ]);
    expect(pins.map((note) => note.isPinned).sort()).toEqual([false, true]);
    await expect(noteSvc.togglePin(viewerId, editorNote.id)).rejects.toBeInstanceOf(
      ForbiddenError
    );

    // Editor can toggle owner's project task and assign tasks
    await expect(
      taskSvc.toggleTaskStatus(editorId, ownerTask.id, "done")
    ).resolves.toMatchObject({ task: { status: "done" } });

    // Editor CANNOT update project settings, delete project, or invite members
    await expect(
      projectSvc.updateProject(projectId, editorId, { name: "Hijacked" })
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      projectSvc.deleteProject(projectId, editorId)
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      inviteSvc.createInvitation(projectId, editorId, {
        email: "new@rbac.test",
        role: "viewer",
      })
    ).rejects.toBeInstanceOf(ForbiddenError);

    // Viewer CAN read the project workspace
    const viewerWorkspace = await projectSvc.getProjectWorkspace(
      projectId,
      viewerId
    );
    expect(viewerWorkspace.viewerRole).toBe("viewer");
    expect(viewerWorkspace.pendingInvitations).toHaveLength(0);
    expect(viewerWorkspace.tasks.length).toBeGreaterThanOrEqual(2);
    expect(viewerWorkspace.notes.length).toBeGreaterThanOrEqual(1);
    expect(viewerWorkspace.activities.length).toBeGreaterThanOrEqual(3);

    // Viewer CANNOT create, edit, toggle, or delete shared tasks or notes
    await expect(
      taskSvc.createTask(viewerId, { projectId, title: "Illegal viewer task" })
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      taskSvc.toggleTaskStatus(viewerId, editorTask.id, "done")
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      taskSvc.updateTask(viewerId, editorTask.id, { title: "Tampered" })
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      taskSvc.deleteTask(viewerId, editorTask.id)
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      noteSvc.createNote(viewerId, { projectId, title: "Illegal viewer note" })
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      noteSvc.updateNote(viewerId, editorNote.id, { content: "Tampered" })
    ).rejects.toBeInstanceOf(ForbiddenError);

    // Viewer CAN attach & snooze private personal reminders on shared project tasks and notes!
    const viewerTaskReminder = await reminderSvc.attachReminder(viewerId, {
      taskId: editorTask.id,
      noteId: null,
      remindAt: Date.now() + 2 * 3_600_000,
      timezone: "UTC",
    });
    expect(viewerTaskReminder.userId).toBe(viewerId);
    expect(viewerTaskReminder.taskId).toBe(editorTask.id);

    const viewerNoteReminder = await reminderSvc.attachReminder(viewerId, {
      noteId: editorNote.id,
      taskId: null,
      remindAt: Date.now() + 3 * 3_600_000,
      timezone: "UTC",
    });
    expect(viewerNoteReminder.userId).toBe(viewerId);
    expect(viewerNoteReminder.noteId).toBe(editorNote.id);

    const snoozed = await reminderSvc.snoozeReminder(
      viewerId,
      viewerTaskReminder.id,
      "15m",
      "UTC"
    );
    expect(snoozed.version).toBe(2);

    // Non-member outsider is rejected on EVERY read, mutation, and reminder attempt
    await expect(
      projectSvc.getProjectWorkspace(projectId, outsiderId)
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      taskSvc.updateTask(outsiderId, editorTask.id, { title: "Outsider hack" })
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      reminderSvc.attachReminder(outsiderId, {
        taskId: editorTask.id,
        noteId: null,
        remindAt: Date.now() + 3_600_000,
        timezone: "UTC",
      })
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("keeps personal Inbox tasks and unlinked notes strictly private to their creator", async () => {
    const { task: personalTask } = await taskSvc.createTask(ownerId, {
      title: "Private personal errand",
    });
    const { note: personalNote } = await noteSvc.createNote(ownerId, {
      title: "Private journal entry",
    });

    await expect(
      taskSvc.updateTask(editorId, personalTask.id, { title: "Snooped" })
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      noteSvc.updateNote(editorId, personalNote.id, { content: "Snooped" })
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      reminderSvc.attachReminder(editorId, {
        taskId: personalTask.id,
        noteId: null,
        remindAt: Date.now() + 3_600_000,
        timezone: "UTC",
      })
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});
