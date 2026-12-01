import { isAdminEmail } from "@repo/core/policies/admin-policy";
import { notificationRepository } from "@repo/core/dal/notification-repository";
import { workspaceRepository } from "@repo/core/dal/workspace-repository";
import { withWorkspaceAuth, workspaceJson } from "@/server/http/workspace-api";

export async function GET() {
  return withWorkspaceAuth(async ({ user }) => {
    const timezone = user.timezone || "UTC";
    const [summary, notifications] = await Promise.all([
      workspaceRepository.getSidebarSummary(user.id, timezone),
      notificationRepository.listRecentForUser(user.id, 20),
    ]);

    return workspaceJson({
      summary,
      notifications,
      timezone,
      userName: user.name,
      isAdmin: user.emailVerified && isAdminEmail(user.email),
    });
  });
}
