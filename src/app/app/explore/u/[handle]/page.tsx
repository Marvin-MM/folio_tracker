import type { Metadata } from "next";
import { CreatorPreview } from "@/components/operations/creator-preview";

export const metadata: Metadata = { title: "Creator profile" };

export default function WorkspaceCreatorProfile({ params }: PageProps<"/app/explore/u/[handle]">) {
  return <CreatorPreview params={params} workspace />;
}
