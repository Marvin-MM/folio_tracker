import { Suspense } from "react";
import { AdminLayoutGuard } from "@/components/admin/admin-layout-guard";
import { WorkspaceViewSkeleton } from "@/components/workspace/view-header";

export default function AdminLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <Suspense fallback={<WorkspaceViewSkeleton />}>
      <AdminLayoutGuard>{children}</AdminLayoutGuard>
    </Suspense>
  );
}
