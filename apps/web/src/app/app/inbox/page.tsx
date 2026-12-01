import type { Metadata } from "next";
import { InboxWorkspaceClient } from "@/components/workspace/inbox-workspace-client";
import { getServerTimestampMs } from "@/lib/query/clock";
import { requireWorkspacePageSession } from "@/server/dal/page-session";
import { taskRepository } from "@repo/core/dal/task-repository";


export const metadata: Metadata = {
  title: "Inbox",
};

interface InboxPageProps {
  searchParams: Promise<{ item?: string }>;
}

export default async function InboxPage({ searchParams }: InboxPageProps) {
  const [{ user }, params] = await Promise.all([
    requireWorkspacePageSession(),
    searchParams,
  ]);

  const timezone = user.timezone || "UTC";
  const initialFetchedAtMs = getServerTimestampMs();
  const { items, referenceUtcMs } =
    await taskRepository.listInboxWithReminders(user.id);

  return (
    <InboxWorkspaceClient
      userId={user.id}
      initialData={{ view: "inbox", items, referenceUtcMs, timezone }}
      initialFetchedAtMs={initialFetchedAtMs}
      initialSelectedId={params.item ?? null}
    />
  );
}
