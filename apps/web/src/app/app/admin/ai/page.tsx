import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ForbiddenError, UnauthorizedError } from "@repo/core/dal/errors";
import { aiAdminService } from "@repo/core/services/ai-admin-service";
import { AiControlPlaneView } from "@/components/admin/ai/ai-control-plane-view";
import { getServerTimestampMs } from "@/lib/query/clock";
import { requireAdmin } from "@/server/dal/auth-guard";
import { redirectToWorkspaceLogin } from "@/server/dal/page-session";
import { fetchAgentCircuitBreakers } from "@/server/services/agent-runtime-client";

export const metadata: Metadata = {
  title: "Admin",
};

export default async function AdminAiControlPlanePage() {
  let adminUser;
  try {
    const authContext = await requireAdmin();
    adminUser = authContext.user;
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return redirectToWorkspaceLogin();
    }
    if (error instanceof ForbiddenError) {
      notFound();
    }
    throw error;
  }

  const [initialDatabaseSnapshot, initialRuntime] = await Promise.all([
    aiAdminService.getControlPlaneSnapshot(),
    fetchAgentCircuitBreakers({
      userId: adminUser.id,
      timezone: adminUser.timezone || "UTC",
    }),
  ]);

  const fetchedAtMs = getServerTimestampMs();

  return (
    <AiControlPlaneView
      initialData={{
        ...initialDatabaseSnapshot,
        runtime: initialRuntime,
        fetchedAtMs,
      }}
      vaultConfigured={Boolean(process.env.AI_SECRETS_ENCRYPTION_KEY?.trim())}
    />
  );
}
