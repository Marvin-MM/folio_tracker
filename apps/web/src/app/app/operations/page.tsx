import type { Metadata } from "next";
import { OperationsHubQueryView } from "@/components/operations/operations-hub-query-view";
import { getServerTimestampMs } from "@/lib/query/clock";
import { requireWorkspacePageSession } from "@/server/dal/page-session";
import { operationService } from "@repo/core/services/operation-service";


export const metadata: Metadata = {
  title: "Operations",
};

export default async function OperationsHubPage() {
  const { user } = await requireWorkspacePageSession();
  const timezone = user.timezone || "UTC";
  const initialFetchedAtMs = getServerTimestampMs();
  const initialData = await operationService.listOperationsHub(user.id);

  return (
    <OperationsHubQueryView
      userId={user.id}
      timezone={timezone}
      initialData={initialData}
      initialDataUpdatedAt={initialFetchedAtMs}
    />
  );
}
