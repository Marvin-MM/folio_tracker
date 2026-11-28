import { endOfDay } from "date-fns";
import { fromZonedTime, toZonedTime } from "date-fns-tz";
import { and, eq, gt, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import type { AppDatabase } from "@/server/db";
import { projectMembers, reminders, tasks } from "@/server/db/schema";

export function getEndOfTodayUtcMs(timezone: string, now = new Date()): number {
  const end = fromZonedTime(endOfDay(toZonedTime(now, timezone)), timezone).getTime();
  return Number.isFinite(end)
    ? end
    : fromZonedTime(endOfDay(toZonedTime(now, "UTC")), "UTC").getTime();
}

/** Shared by sidebar counts and task lists so reminders and revocations affect both. */
export function smartViewFilter(
  database: AppDatabase,
  userId: string,
  endOfTodayMs: number,
  view: "today" | "upcoming"
) {
  const compare = view === "today" ? lte : gt;
  const dueReminders = database
    .select({ id: reminders.taskId })
    .from(reminders)
    .where(
      and(
        eq(reminders.userId, userId),
        isNotNull(reminders.taskId),
        inArray(
          reminders.status,
          view === "today"
            ? ["scheduled", "snoozed"]
            : ["scheduled", "snoozed", "pending_far"]
        ),
        compare(reminders.remindAt, endOfTodayMs)
      )
    );
  const memberProjects = database
    .select({ id: projectMembers.projectId })
    .from(projectMembers)
    .where(eq(projectMembers.userId, userId));
  return and(
    eq(tasks.userId, userId),
    inArray(tasks.status, ["todo", "in_progress"]),
    or(isNull(tasks.projectId), inArray(tasks.projectId, memberProjects)),
    or(compare(tasks.dueAt, endOfTodayMs), inArray(tasks.id, dueReminders))
  );
}
