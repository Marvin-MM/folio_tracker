import type { Metadata } from "next";
import { TodayWorkspaceClient } from "@/components/workspace/today-workspace-client";
import { getServerTimestampMs } from "@/lib/query/clock";
import { requireWorkspacePageSession } from "@/server/dal/page-session";
import { taskRepository } from "@repo/core/dal/task-repository";
import { habitService } from "@repo/core/services/habit-service";


export const metadata: Metadata = {
  title: "Today",
};

interface TodayPageProps {
  searchParams: Promise<{ item?: string }>;
}

export default async function TodayPage({ searchParams }: TodayPageProps) {
  const [{ user }, params] = await Promise.all([
    requireWorkspacePageSession(),
    searchParams,
  ]);

  const timezone = user.timezone || "UTC";
  const initialFetchedAtMs = getServerTimestampMs();
  const [{ items, referenceUtcMs }, habitsStrip] = await Promise.all([
    taskRepository.listTodayWithReminders(user.id, timezone),
    habitService.getTodayHabitsStrip(user.id, timezone),
  ]);

  return (
    <TodayWorkspaceClient
      userId={user.id}
      initialData={{
        view: "today",
        items,
        referenceUtcMs,
        timezone,
        habitsStrip,
      }}
      initialFetchedAtMs={initialFetchedAtMs}
      initialSelectedId={params.item ?? null}
    />
  );
}
