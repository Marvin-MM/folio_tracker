import type { Metadata } from "next";
import { OperationPreview } from "@/components/operations/operation-preview";

export const metadata: Metadata = { title: "Operation preview" };

export default function WorkspaceOperationPreview(props: PageProps<"/app/explore/ops/[slug]">) {
  return <OperationPreview {...props} workspace />;
}
