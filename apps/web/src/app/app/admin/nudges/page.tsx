import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ForbiddenError, UnauthorizedError } from "@repo/core/dal/errors";
import { systemNudgeService } from "@repo/core/services/system-nudge-service";
import { AdminNudgesView } from "@/components/admin/nudges/admin-nudges-view";
import { requireAdmin } from "@/server/dal/auth-guard";
import { redirectToWorkspaceLogin } from "@/server/dal/page-session";

export const metadata: Metadata = {
  title: "Admin · Daily Nudges",
};

export default async function AdminNudgesPage() {
  let user;
  try {
    const authContext = await requireAdmin();
    user = authContext.user;
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return redirectToWorkspaceLogin();
    }
    if (error instanceof ForbiddenError) {
      notFound();
    }
    throw error;
  }

  const [initialData, initialDiagnostics] = await Promise.all([
    systemNudgeService.getAdminAnalytics(7),
    systemNudgeService.getAdminPipelineDiagnostics(),
  ]);

  return (
    <AdminNudgesView
      initialData={initialData}
      initialDiagnostics={initialDiagnostics}
      timezone={user.timezone || "UTC"}
    />
  );
}
