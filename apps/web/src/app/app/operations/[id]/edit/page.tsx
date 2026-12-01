import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { OperationEditQueryView } from "@/components/operations/operation-edit-query-view";
import { getServerTimestampMs } from "@/lib/query/clock";
import { requireWorkspacePageSession } from "@/server/dal/page-session";
import { ForbiddenError, NotFoundError } from "@repo/core/dal/errors";
import { operationService } from "@repo/core/services/operation-service";

export const metadata: Metadata = {
  title: "Edit Operation",
};

interface OperationEditPageProps {
  params: Promise<{ id: string }>;
}

export default async function OperationEditPage({
  params,
}: OperationEditPageProps) {
  const [{ user }, { id }] = await Promise.all([requireWorkspacePageSession(), params]);
  const timezone = user.timezone || "UTC";
  const initialFetchedAtMs = getServerTimestampMs();

  let detail;
  try {
    detail = await operationService.getOperationDetail(user.id, id);
  } catch (error) {
    if (error instanceof ForbiddenError || error instanceof NotFoundError) {
      notFound();
    }
    throw error;
  }

  if (!detail.access.capabilities.canEditSteps) {
    notFound();
  }

  return (
    <OperationEditQueryView
      userId={user.id}
      operationId={id}
      timezone={timezone}
      initialData={detail}
      initialDataUpdatedAt={initialFetchedAtMs}
    />
  );
}
