import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ProjectWorkspaceClient } from "@/components/workspace/project-workspace-client";
import { getServerTimestampMs } from "@/lib/query/clock";
import { requireWorkspacePageSession } from "@/server/dal/page-session";
import { ForbiddenError, NotFoundError } from "@repo/core/dal/errors";
import { projectService } from "@repo/core/services/project-service";

export const metadata: Metadata = {
  title: "Project",
};

interface ProjectPageProps {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ tab?: string; item?: string }>;
}

export default async function ProjectPage({
  params,
  searchParams,
}: ProjectPageProps) {
  const [{ user }, { projectId }, query] = await Promise.all([
    requireWorkspacePageSession(),
    params,
    searchParams,
  ]);

  const initialFetchedAtMs = getServerTimestampMs();
  let workspace;
  try {
    workspace = await projectService.getProjectWorkspace(projectId, user.id);
  } catch (error) {
    if (error instanceof ForbiddenError || error instanceof NotFoundError) {
      notFound();
    }
    throw error;
  }

  const initialTab =
    query.tab === "notes" || query.tab === "activity" ? query.tab : "tasks";

  return (
    <ProjectWorkspaceClient
      userId={user.id}
      projectId={projectId}
      initialData={{ workspace, timezone: user.timezone || "UTC" }}
      initialFetchedAtMs={initialFetchedAtMs}
      initialTab={initialTab}
      initialSelectedId={query.item ?? null}
    />
  );
}
