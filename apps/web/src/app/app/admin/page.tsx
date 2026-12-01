import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { AdminPortalView } from "@/components/admin/admin-portal-view";
import { getServerTimestampMs } from "@/lib/query/clock";
import { requireAdmin } from "@/server/dal/auth-guard";
import { redirectToWorkspaceLogin } from "@/server/dal/page-session";
import { ForbiddenError, UnauthorizedError } from "@repo/core/dal/errors";
import { adminService } from "@/server/services/admin-service";


export const metadata: Metadata = {
  title: "Admin",
};

export default async function AdminPortalPage() {
  let user;
  try {
    // Reuses AppShellLayout's per-request React.cache() Turso lookup (~0ms)
    const authContext = await requireAdmin();
    user = authContext.user;
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return redirectToWorkspaceLogin();
    }
    if (error instanceof ForbiddenError) {
      // Zero discovery leak: return 404 for authenticated non-admins
      notFound();
    }
    throw error;
  }

  const initialFetchedAtMs = getServerTimestampMs();
  const initialData = await adminService.getOverviewSummary();

  return (
    <AdminPortalView
      currentUserId={user.id}
      timezone={user.timezone || "UTC"}
      initialData={initialData}
      initialFetchedAtMs={initialFetchedAtMs}
    />
  );
}
