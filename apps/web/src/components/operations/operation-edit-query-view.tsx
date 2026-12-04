"use client";

import { useState } from "react";
import { OperationBuilderView } from "@/components/operations/operation-builder-view";
import { useOperationDetailQuery } from "@/hooks/use-workspace-queries";
import type { OperationDetailPayload } from "@repo/core/services/operation-service";

export function OperationEditQueryView({
  userId,
  operationId,
  timezone,
  initialData,
  initialDataUpdatedAt,
}: {
  userId: string;
  operationId: string;
  timezone: string;
  initialData: OperationDetailPayload;
  initialDataUpdatedAt: number;
}) {
  const [formRevision, setFormRevision] = useState(0);
  const { data, refetch } = useOperationDetailQuery(
    userId,
    operationId,
    initialData,
    initialDataUpdatedAt
  );
  const resolved = data ?? initialData;

  return (
    <OperationBuilderView
      key={formRevision}
      mode="edit"
      timezone={timezone}
      detail={resolved}
      linkOptions={resolved.linkOptions}
      onReloadLatest={async () => {
        const result = await refetch();
        if (!result.isSuccess) return false;
        setFormRevision((version) => version + 1);
        return true;
      }}
    />
  );
}
