import { notFound } from "next/navigation";
import { ForbiddenError, UnauthorizedError } from "@repo/core/dal/errors";
import { AdminSubnav } from "@/components/admin/admin-subnav";
import { requireAdmin } from "@/server/dal/auth-guard";
import { redirectToWorkspaceLogin } from "@/server/dal/page-session";

export async function AdminLayoutGuard({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  try {
    await requireAdmin();
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return redirectToWorkspaceLogin();
    }
    if (error instanceof ForbiddenError) {
      notFound();
    }
    throw error;
  }

  return (
    <div
      data-agent-hidden
      className="flex min-w-0 flex-1 flex-col bg-background"
    >
      <AdminSubnav />
      <div className="flex min-w-0 flex-1 flex-col">{children}</div>
    </div>
  );
}
