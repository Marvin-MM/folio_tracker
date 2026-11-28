import { readableReminderTarget } from "./reminder-repository";
import { getEndOfTodayUtcMs, smartViewFilter } from "./task-smart-view";
import { and, asc, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, type AppDatabase } from "@/server/db";
import {
  habits,
  notes,
  notifications,
  operations,
  projectMembers,
  projects,
  reminders,
  tasks,
  type NoteRecord,
  type ProjectRole,
  type ReminderRecord,
  type TaskRecord,
} from "@/server/db/schema";
export interface SidebarProjectItem {
  id: string;
  name: string;
  colorToken: string;
  role: ProjectRole;
  memberCount: number;
}

export interface SidebarSummary {
  inboxCount: number;
  todayCount: number;
  upcomingCount: number;
  remindersCount: number;
  notesCount: number;
  habitsCount: number;
  operationsCount: number;
  unreadNotificationsCount: number;
  projects: SidebarProjectItem[];
}

export interface TaskQueryResult {
  items: TaskRecord[];
  referenceUtcMs: number;
}

export interface WorkspaceRepository {
  getSidebarSummary(userId: string, timezone: string): Promise<SidebarSummary>;
  listInboxTasks(userId: string): Promise<TaskQueryResult>;
  listTodayTasks(userId: string, timezone: string): Promise<TaskQueryResult>;
  listUpcomingReminders(userId: string): Promise<ReminderRecord[]>;
  listNotes(userId: string): Promise<NoteRecord[]>;
}

export class DrizzleWorkspaceRepository implements WorkspaceRepository {
  constructor(private readonly database: AppDatabase = db) {}

  async getSidebarSummary(
    userId: string,
    timezone: string
  ): Promise<SidebarSummary> {
    const endOfTodayMs = getEndOfTodayUtcMs(timezone);
    const database = this.database;
    const counts = { value: count() };
    const taskCount = (view: "today" | "upcoming") =>
      database
        .select(counts)
        .from(tasks)
        .where(smartViewFilter(database, userId, endOfTodayMs, view));

    // One database snapshot and one network request, regardless of reminder cardinality.
    const [
      inbox,
      today,
      upcoming,
      activeReminders,
      personalNotes,
      activeHabits,
      ownedOperations,
      unread,
      memberProjects,
    ] = await database.batch([
      database
        .select(counts)
        .from(tasks)
        .where(
          and(
            eq(tasks.userId, userId),
            isNull(tasks.projectId),
            inArray(tasks.status, ["todo", "in_progress"])
          )
        ),
      taskCount("today"),
      taskCount("upcoming"),
      database
        .select(counts)
        .from(reminders)
        .leftJoin(tasks, eq(reminders.taskId, tasks.id))
        .leftJoin(notes, eq(reminders.noteId, notes.id))
        .where(
          and(
            eq(reminders.userId, userId),
            inArray(reminders.status, ["pending_far", "scheduled", "snoozed"]),
            readableReminderTarget(database, userId)
          )
        ),
      database
        .select(counts)
        .from(notes)
        .where(and(eq(notes.userId, userId), isNull(notes.projectId))),
      database
        .select(counts)
        .from(habits)
        .where(and(eq(habits.userId, userId), eq(habits.isArchived, false))),
      database
        .select(counts)
        .from(operations)
        .where(and(eq(operations.ownerId, userId), eq(operations.isArchived, false))),
      database
        .select(counts)
        .from(notifications)
        .where(and(eq(notifications.userId, userId), eq(notifications.isRead, false))),
      database
        .select({
          id: projects.id,
          name: projects.name,
          colorToken: projects.colorToken,
          role: projectMembers.role,
          memberCount:
            sql<number>`(select count(*) from project_members as members where members.project_id = ${projects.id})`.mapWith(
              Number
            ),
        })
        .from(projectMembers)
        .innerJoin(projects, eq(projectMembers.projectId, projects.id))
        .where(and(eq(projectMembers.userId, userId), eq(projects.isArchived, false)))
        .orderBy(asc(projects.name), asc(projects.id)),
    ]);

    return {
      inboxCount: inbox[0]?.value ?? 0,
      todayCount: today[0]?.value ?? 0,
      upcomingCount: upcoming[0]?.value ?? 0,
      remindersCount: activeReminders[0]?.value ?? 0,
      notesCount: personalNotes[0]?.value ?? 0,
      habitsCount: activeHabits[0]?.value ?? 0,
      operationsCount: ownedOperations[0]?.value ?? 0,
      unreadNotificationsCount: unread[0]?.value ?? 0,
      projects: memberProjects,
    };
  }

  async listInboxTasks(userId: string): Promise<TaskQueryResult> {
    const items = await this.database
      .select()
      .from(tasks)
      .where(
        and(
          eq(tasks.userId, userId),
          isNull(tasks.projectId),
          inArray(tasks.status, ["todo", "in_progress"])
        )
      )
      .orderBy(asc(tasks.position), asc(tasks.id))
      .limit(100);

    return { items, referenceUtcMs: Date.now() };
  }

  async listTodayTasks(
    userId: string,
    timezone: string
  ): Promise<TaskQueryResult> {
    const referenceUtcMs = Date.now();
    const endOfTodayMs = getEndOfTodayUtcMs(timezone, new Date(referenceUtcMs));

    const items = await this.database
      .select()
      .from(tasks)
      .where(smartViewFilter(this.database, userId, endOfTodayMs, "today"))
      .orderBy(asc(tasks.dueAt), asc(tasks.position), asc(tasks.id))
      .limit(100);

    return { items, referenceUtcMs };
  }

  async listUpcomingReminders(userId: string): Promise<ReminderRecord[]> {
    return this.database
      .select()
      .from(reminders)
      .where(
        and(
          eq(reminders.userId, userId),
          inArray(reminders.status, ["pending_far", "scheduled", "snoozed"])
        )
      )
      .orderBy(asc(reminders.remindAt), asc(reminders.id))
      .limit(100);
  }

  async listNotes(userId: string): Promise<NoteRecord[]> {
    return this.database
      .select()
      .from(notes)
      .where(and(eq(notes.userId, userId), isNull(notes.projectId)))
      .orderBy(desc(notes.isPinned), desc(notes.updatedAt), asc(notes.id))
      .limit(100);
  }
}

export const workspaceRepository: WorkspaceRepository =
  new DrizzleWorkspaceRepository(db);
