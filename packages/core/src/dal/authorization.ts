import { and, eq, inArray } from "drizzle-orm";
import { db, withDbRetry, type AppDatabase, type DbExecutor } from "@repo/db";
import {
  notes,
  projectMembers,
  tasks,
  users,
  type ProjectMemberRecord,
  type ProjectRole,
  type ReminderTarget,
} from "@repo/db/schema";
import { isAdminEmail } from "../policies/admin-policy";
import { ForbiddenError } from "./errors";

export interface ProjectMembershipLookup {
  findMembership(
    projectId: string,
    userId: string,
    executor?: DbExecutor
  ): Promise<Pick<ProjectMemberRecord, "projectId" | "userId" | "role"> | null>;
}

export function createDrizzleMembershipLookup(
  database: AppDatabase = db
): ProjectMembershipLookup {
  return {
    async findMembership(
      projectId: string,
      userId: string,
      executor: DbExecutor = database
    ) {
      const [membership] = await executor
        .select({
          projectId: projectMembers.projectId,
          userId: projectMembers.userId,
          role: projectMembers.role,
        })
        .from(projectMembers)
        .where(
          and(
            eq(projectMembers.projectId, projectId),
            eq(projectMembers.userId, userId)
          )
        )
        .limit(1);

      return membership ?? null;
    },
  };
}

const defaultMembershipLookup = createDrizzleMembershipLookup(db);

export interface LiveUserShellStatus {
  isAdmin: boolean;
  isSuspended: boolean;
  email: string | null;
  name: string | null;
  timezone: string | null;
  emailRemindersEnabled: boolean | null;
}

export async function queryLiveUserShellStatus(
  userId: string,
  database: AppDatabase = db,
  rawAdminEnv: string | undefined = process.env.ADMIN_EMAILS
): Promise<LiveUserShellStatus> {
  if (!userId) {
    return {
      isAdmin: false,
      isSuspended: false,
      email: null,
      name: null,
      timezone: null,
      emailRemindersEnabled: null,
    };
  }

  const [row] = await database
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      emailVerified: users.emailVerified,
      role: users.role,
      isSuspended: users.isSuspended,
      timezone: users.timezone,
      emailRemindersEnabled: users.emailRemindersEnabled,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!row) {
    return {
      isAdmin: false,
      isSuspended: false,
      email: null,
      name: null,
      timezone: null,
      emailRemindersEnabled: null,
    };
  }

  if (row.isSuspended) {
    return {
      isAdmin: false,
      isSuspended: true,
      email: row.email,
      name: row.name,
      timezone: row.timezone,
      emailRemindersEnabled: row.emailRemindersEnabled,
    };
  }

  const allowedByEnv = row.emailVerified && isAdminEmail(row.email, rawAdminEnv);

  if (allowedByEnv && row.role !== "admin") {
    await withDbRetry(() =>
      database
        .update(users)
        .set({ role: "admin", updatedAt: new Date() })
        .where(eq(users.id, row.id))
    );
  } else if (!allowedByEnv && row.role === "admin") {
    await withDbRetry(() =>
      database
        .update(users)
        .set({ role: "user", updatedAt: new Date() })
        .where(eq(users.id, row.id))
    );
  }

  return {
    isAdmin: allowedByEnv,
    isSuspended: row.isSuspended,
    email: row.email,
    name: row.name,
    timezone: row.timezone,
    emailRemindersEnabled: row.emailRemindersEnabled,
  };
}

/**
 * Defense-in-depth project authorization guard backed directly by Turso's
 * composite primary key `(project_id, user_id)`.
 */
export async function assertProjectRole(
  projectId: string,
  userId: string,
  allowedRoles: readonly ProjectRole[],
  lookup: ProjectMembershipLookup = defaultMembershipLookup,
  executor?: DbExecutor
): Promise<Pick<ProjectMemberRecord, "projectId" | "userId" | "role">> {
  if (!projectId || !userId || allowedRoles.length === 0) {
    throw new ForbiddenError();
  }

  const membership = await lookup.findMembership(projectId, userId, executor);

  if (!membership || !allowedRoles.includes(membership.role)) {
    throw new ForbiddenError();
  }

  return membership;
}

/**
 * Centralized entity read authorization guard backed directly by Turso.
 */
export async function canUserReadEntity(
  userId: string,
  target: ReminderTarget | { taskId?: string | null; noteId?: string | null },
  executor: DbExecutor = db
): Promise<boolean> {
  if (!userId) return false;

  const hasTask = typeof target.taskId === "string" && target.taskId.length > 0;
  const hasNote = typeof target.noteId === "string" && target.noteId.length > 0;

  if (hasTask === hasNote) {
    return false;
  }

  if (hasTask && target.taskId) {
    const [row] = await executor
      .select({
        isSuspended: users.isSuspended,
        ownerId: tasks.userId,
        projectId: tasks.projectId,
        memberRole: projectMembers.role,
      })
      .from(tasks)
      .innerJoin(users, eq(users.id, userId))
      .leftJoin(
        projectMembers,
        and(
          eq(projectMembers.projectId, tasks.projectId),
          eq(projectMembers.userId, userId)
        )
      )
      .where(eq(tasks.id, target.taskId))
      .limit(1);

    if (!row || row.isSuspended) return false;
    if (row.projectId === null) {
      return row.ownerId === userId;
    }
    return row.memberRole !== null;
  }

  if (hasNote && target.noteId) {
    const [row] = await executor
      .select({
        isSuspended: users.isSuspended,
        ownerId: notes.userId,
        projectId: notes.projectId,
        memberRole: projectMembers.role,
      })
      .from(notes)
      .innerJoin(users, eq(users.id, userId))
      .leftJoin(
        projectMembers,
        and(
          eq(projectMembers.projectId, notes.projectId),
          eq(projectMembers.userId, userId)
        )
      )
      .where(eq(notes.id, target.noteId))
      .limit(1);

    if (!row || row.isSuspended) return false;
    if (row.projectId === null) {
      return row.ownerId === userId;
    }
    return row.memberRole !== null;
  }

  return false;
}

/**
 * Batch-verifies in a single SQL round-trip that `userId` (non-suspended) can
 * read every note ID in `noteIds` (either personal owned or active project member).
 */
export async function canUserReadAllNotes(
  userId: string,
  noteIds: readonly string[],
  executor: DbExecutor = db
): Promise<boolean> {
  if (!userId) return false;
  const uniqueIds = Array.from(new Set(noteIds.filter(Boolean)));
  if (uniqueIds.length === 0) return true;

  const rows = await executor
    .select({
      id: notes.id,
      isSuspended: users.isSuspended,
      ownerId: notes.userId,
      projectId: notes.projectId,
      memberRole: projectMembers.role,
    })
    .from(notes)
    .innerJoin(users, eq(users.id, userId))
    .leftJoin(
      projectMembers,
      and(
        eq(projectMembers.projectId, notes.projectId),
        eq(projectMembers.userId, userId)
      )
    )
    .where(inArray(notes.id, uniqueIds));

  if (rows.length !== uniqueIds.length) {
    return false;
  }

  return rows.every((row) => {
    if (row.isSuspended) return false;
    if (row.projectId === null) {
      return row.ownerId === userId;
    }
    return row.memberRole !== null;
  });
}
