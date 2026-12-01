import type { Metadata } from "next";
import { NotesWorkspaceClient } from "@/components/workspace/notes-workspace-client";
import { getServerTimestampMs } from "@/lib/query/clock";
import { requireWorkspacePageSession } from "@/server/dal/page-session";
import { noteRepository } from "@repo/core/dal/note-repository";


export const metadata: Metadata = {
  title: "Notes",
};

interface NotesPageProps {
  searchParams: Promise<{ item?: string }>;
}

export default async function NotesPage({ searchParams }: NotesPageProps) {
  const [{ user }, params] = await Promise.all([
    requireWorkspacePageSession(),
    searchParams,
  ]);

  const timezone = user.timezone || "UTC";
  const initialFetchedAtMs = getServerTimestampMs();
  const items = await noteRepository.listNotesWithReminders(user.id);

  return (
    <NotesWorkspaceClient
      userId={user.id}
      initialData={{ items, timezone }}
      initialFetchedAtMs={initialFetchedAtMs}
      initialSelectedId={params.item ?? null}
    />
  );
}
