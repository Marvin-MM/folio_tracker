import { and, count, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { WorkspaceAnalyticsInput, WorkspaceAnalyticsResult } from "@repo/contracts";
import { readableReminderTarget } from "@repo/core/dal/reminder-repository";
import { addDaysToDateKey, getLocalDateKey } from "@repo/core/domain/habit-analytics";
import { zonedWallClockToUtcMs } from "@repo/core/lib/reminder-presets";
import type { AppDatabase } from "@repo/db";
import { habitLogs, habits, notes, operationMembers, operations, projectMembers, projects, reminders, tasks } from "@repo/db/schema";
import { AgentNotFoundError, AgentValidationError } from "../../../domain/errors/agent-errors";

function pointsFor(
  labels: Record<string, string>,
  counts: ReadonlyArray<{ id: string; value: number }>,
): WorkspaceAnalyticsResult["points"] {
  const values = new Map(counts.map(({ id, value }) => [id, value]));
  return Object.entries(labels).map(([id, label]) => ({ id, label, value: values.get(id) ?? 0 }));
}

export function localDayStart(date: string, timezone: string): number {
  const midnight = zonedWallClockToUtcMs(date, "00:00", timezone) ?? Date.parse(`${date}T00:00:00Z`);
  if (getLocalDateKey(midnight, timezone) === date && getLocalDateKey(midnight - 1, timezone) < date) return midnight;

  // Some zones skip local midnight or repeat it when the clock changes.
  let before = midnight - 36 * 3_600_000;
  let after = midnight + 36 * 3_600_000;
  while (after - before > 1) {
    const middle = before + Math.floor((after - before) / 2);
    if (getLocalDateKey(middle, timezone) < date) before = middle;
    else after = middle;
  }
  return after;
}

export async function readWorkspaceAnalytics(
  database: AppDatabase,
  userId: string,
  timezone: string,
  input: WorkspaceAnalyticsInput,
  activeProjectId?: string,
  now = Date.now(),
): Promise<WorkspaceAnalyticsResult> {
  const memberships = database.select({ id: projectMembers.projectId }).from(projectMembers)
    .innerJoin(projects, eq(projects.id, projectMembers.projectId))
    .where(and(eq(projectMembers.userId, userId), eq(projects.isArchived, false)));
  const projectScope = input.scope === "project" || Boolean(input.projectName);
  if (projectScope && !input.projectName && !activeProjectId) {
    throw new AgentValidationError("Specify a project name or open the project first.");
  }
  let projectId: string | undefined;
  let resolvedProjectName: string | undefined;
  if (projectScope) {
    const matches = await database.select({ id: projects.id, name: projects.name }).from(projects)
      .where(and(inArray(projects.id, memberships), input.projectName
        ? eq(sql`lower(${projects.name})`, input.projectName.toLowerCase())
        : eq(projects.id, activeProjectId!)))
      .limit(2);
    if (!matches.length) throw new AgentNotFoundError("No accessible active project matched that request.");
    if (matches.length > 1) throw new AgentValidationError("More than one project has that name. Open the intended project first.");
    projectId = matches[0]!.id;
    resolvedProjectName = matches[0]!.name;
  }

  const personal = input.scope === "personal" && !projectScope;
  const access = (table: typeof tasks | typeof notes) => {
    const alone = and(eq(table.userId, userId), isNull(table.projectId));
    if (personal) return alone;
    const project = inArray(table.projectId, memberships);
    return projectId ? and(eq(table.projectId, projectId), project) : or(alone, project);
  };
  const reminderScope = projectId
    ? or(and(eq(tasks.projectId, projectId), access(tasks)), and(eq(notes.projectId, projectId), access(notes)))
    : personal ? or(access(tasks), access(notes)) : readableReminderTarget(database, userId);
  const base = {
    kind: "workspace.analytics" as const,
    scopeLabel: projectId ? (resolvedProjectName ?? input.projectName ?? "Selected project") : personal ? "Personal items" : "Your workspace",
    timezone,
  };

  switch (input.metric) {
    case "task_status": {
      const rows = await database.select({ id: tasks.status, value: count() }).from(tasks)
        .where(access(tasks)).groupBy(tasks.status);
      const total = rows.reduce((sum, row) => row.id === "archived" ? sum : sum + row.value, 0);
      const done = rows.find(({ id }) => id === "done")?.value ?? 0;
      return {
        ...base,
        chartHint: "donut",
        title: "Tasks by status",
        description: "Current status of tasks in this scope.",
        completionRatePercent: total ? Math.round(done / total * 100) : undefined,
        points: pointsFor({ todo: "To do", in_progress: "In progress", done: "Done", archived: "Archived" }, rows),
      };
    }
    case "task_priority_breakdown": {
      const rows = await database.select({ id: tasks.priority, value: count() }).from(tasks)
        .where(and(access(tasks), inArray(tasks.status, ["todo", "in_progress"]))).groupBy(tasks.priority);
      return {
        ...base,
        chartHint: "bar",
        title: "Open tasks by priority",
        description: "Distribution of open tasks across priority levels.",
        points: pointsFor({ high: "High", medium: "Medium", low: "Low", none: "No priority" }, rows),
      };
    }
    case "project_task_breakdown": {
      const rows = await database
        .select({
          id: sql<string>`coalesce(${tasks.projectId}, 'personal')`,
          label: sql<string>`coalesce(${projects.name}, 'Personal')`,
          value: count(),
        })
        .from(tasks)
        .leftJoin(projects, eq(tasks.projectId, projects.id))
        .where(and(access(tasks), inArray(tasks.status, ["todo", "in_progress", "done"])))
        .groupBy(tasks.projectId, projects.name)
        .limit(20);
      const sorted = [...rows].sort((a, b) => b.value - a.value);
      return {
        ...base,
        chartHint: "horizontal_bar",
        title: "Tasks by project",
        description: "Active and completed tasks grouped by project.",
        points: sorted.length > 0 ? sorted : [{ id: "personal", label: "Personal", value: 0 }],
      };
    }
    case "task_completion": {
      const through = getLocalDateKey(now, timezone);
      const from = addDaysToDateKey(through, 1 - input.days);
      const days = Array.from({ length: input.days }, (_, index) => addDaysToDateKey(from, index));
      const starts = days.map((date) => localDayStart(date, timezone));
      const conditions = days.slice(1).map((date, index) => sql`when ${tasks.completedAt} >= ${starts[index + 1]} then ${date}`);
      const bucket = conditions.length ? sql<string>`case ${sql.join(conditions.reverse(), sql.raw(" "))} else ${from} end` : sql<string>`${from}`;
      const rows = await database.select({ id: bucket, value: count() }).from(tasks)
        .where(and(access(tasks), gte(tasks.completedAt, starts[0]!), lte(tasks.completedAt, now))).groupBy(bucket);
      return {
        ...base,
        chartHint: "area",
        title: "Task completions",
        description: "Tasks by recorded completion date in your timezone.",
        period: { from, through },
        points: pointsFor(Object.fromEntries(days.map((date) => [date, date])), rows),
      };
    }
    case "reminder_status": {
      const rows = await database.select({ id: reminders.status, value: count() }).from(reminders)
        .leftJoin(tasks, eq(reminders.taskId, tasks.id)).leftJoin(notes, eq(reminders.noteId, notes.id))
        .where(and(eq(reminders.userId, userId), reminderScope)).groupBy(reminders.status);
      return {
        ...base,
        chartHint: "donut",
        title: "Reminders by status",
        description: "Your reminders for items you can currently access.",
        points: pointsFor({ pending_far: "In the future", scheduled: "Scheduled", snoozed: "Snoozed", sent: "Sent", cancelled: "Cancelled" }, rows),
      };
    }
    case "habit_checkins": {
      const through = getLocalDateKey(now, timezone);
      const from = addDaysToDateKey(through, 1 - input.days);
      const rows = await database.select({ id: habitLogs.status, value: count() }).from(habitLogs)
        .innerJoin(habits, eq(habitLogs.habitId, habits.id))
        .where(and(eq(habitLogs.userId, userId), eq(habits.userId, userId), gte(habitLogs.dateKey, from), lte(habitLogs.dateKey, through),
          projectId ? and(eq(habits.linkedProjectId, projectId), inArray(habits.linkedProjectId, memberships))
            : personal ? isNull(habits.linkedProjectId) : undefined))
        .groupBy(habitLogs.status);
      const done = rows.find(({ id }) => id === "done")?.value ?? 0;
      const total = rows.reduce((sum, row) => sum + row.value, 0);
      return {
        ...base,
        chartHint: "donut",
        title: "Habit check-ins",
        description: "Recorded check-ins in this period.",
        completionRatePercent: total ? Math.round((done / total) * 100) : undefined,
        period: { from, through },
        points: pointsFor({ done: "Done", missed: "Missed", skipped: "Skipped" }, rows),
      };
    }
    case "habit_daily_trend": {
      const through = getLocalDateKey(now, timezone);
      const from = addDaysToDateKey(through, 1 - input.days);
      const days = Array.from({ length: input.days }, (_, index) => addDaysToDateKey(from, index));
      const rows = await database
        .select({ id: habitLogs.dateKey, value: count() })
        .from(habitLogs)
        .innerJoin(habits, eq(habitLogs.habitId, habits.id))
        .where(and(
          eq(habitLogs.userId, userId),
          eq(habits.userId, userId),
          eq(habitLogs.status, "done"),
          gte(habitLogs.dateKey, from),
          lte(habitLogs.dateKey, through),
          projectId ? and(eq(habits.linkedProjectId, projectId), inArray(habits.linkedProjectId, memberships))
            : personal ? isNull(habits.linkedProjectId) : undefined,
        ))
        .groupBy(habitLogs.dateKey);
      return {
        ...base,
        chartHint: "area",
        title: "Daily habit completions",
        description: "Habits marked done per day in your timezone.",
        period: { from, through },
        points: pointsFor(Object.fromEntries(days.map((date) => [date, date])), rows),
      };
    }
    case "overview": {
      const directOperations = database.select({ id: operationMembers.operationId }).from(operationMembers)
        .where(eq(operationMembers.userId, userId));
      const readableOperations = or(eq(operations.ownerId, userId), inArray(operations.id, directOperations),
        and(eq(operations.shareWithProject, true), inArray(operations.projectId, memberships)));
      const [open, done, noteCount, activeReminders, projectCount, habitCount, operationCount] = await database.batch([
        database.select({ value: count() }).from(tasks).where(and(access(tasks), inArray(tasks.status, ["todo", "in_progress"]))),
        database.select({ value: count() }).from(tasks).where(and(access(tasks), eq(tasks.status, "done"))),
        database.select({ value: count() }).from(notes).where(access(notes)),
        database.select({ value: count() }).from(reminders)
          .leftJoin(tasks, eq(reminders.taskId, tasks.id)).leftJoin(notes, eq(reminders.noteId, notes.id))
          .where(and(eq(reminders.userId, userId), reminderScope, inArray(reminders.status, ["scheduled", "pending_far", "snoozed"]))),
        database.select({ value: count() }).from(projects).where(and(inArray(projects.id, memberships),
          projectId ? eq(projects.id, projectId) : personal ? sql`0` : undefined)),
        database.select({ value: count() }).from(habits).where(and(eq(habits.userId, userId), eq(habits.isArchived, false),
          projectId ? and(eq(habits.linkedProjectId, projectId), inArray(habits.linkedProjectId, memberships))
            : personal ? isNull(habits.linkedProjectId) : undefined)),
        database.select({ value: count() }).from(operations).where(and(readableOperations, eq(operations.isArchived, false),
          projectId ? and(eq(operations.projectId, projectId), inArray(operations.projectId, memberships))
            : personal ? and(eq(operations.ownerId, userId), isNull(operations.projectId)) : undefined)),
      ]);
      const counts = [
        { id: "projects", label: "Active projects", value: projectCount[0]?.value ?? 0 },
        { id: "open", label: "Open tasks", value: open[0]?.value ?? 0 },
        { id: "done", label: "Completed tasks", value: done[0]?.value ?? 0 },
        { id: "notes", label: "Notes", value: noteCount[0]?.value ?? 0 },
        { id: "reminders", label: "Active reminders", value: activeReminders[0]?.value ?? 0 },
        { id: "habits", label: "Active habits", value: habitCount[0]?.value ?? 0 },
        { id: "operations", label: "Accessible Operations", value: operationCount[0]?.value ?? 0 },
      ];
      return {
        ...base,
        chartHint: "kpi_bar",
        title: "Workspace overview",
        description: "Current counts for items in this scope.",
        points: counts,
      };
    }
  }
}
