import { NextResponse } from "next/server";
import { ForbiddenError, UnauthorizedError } from "@repo/core/dal/errors";
import { aiAdminService } from "@repo/core/services/ai-admin-service";
import { requireAdmin } from "@/server/dal/auth-guard";
import { fetchAgentCircuitBreakers } from "@/server/services/agent-runtime-client";

const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
} as const;

export async function GET() {
  let adminUser;
  try {
    const auth = await requireAdmin();
    adminUser = auth.user;
  } catch (error) {
    if (error instanceof UnauthorizedError) {
      return NextResponse.json(
        { ok: false, error: { code: "UNAUTHORIZED", message: "Authentication required." } },
        { status: 401, headers: PRIVATE_HEADERS }
      );
    }
    if (error instanceof ForbiddenError) {
      return NextResponse.json(
        { ok: false, error: { code: "FORBIDDEN", message: "Administrator privileges required." } },
        { status: 403, headers: PRIVATE_HEADERS }
      );
    }
    return NextResponse.json(
      { ok: false, error: { code: "INTERNAL_ERROR", message: "Unexpected error." } },
      { status: 500, headers: PRIVATE_HEADERS }
    );
  }

  const [databaseSnapshot, runtime] = await Promise.all([
    aiAdminService.getControlPlaneSnapshot(),
    fetchAgentCircuitBreakers({
      userId: adminUser.id,
      timezone: adminUser.timezone || "UTC",
    }),
  ]);

  return NextResponse.json(
    {
      ok: true,
      data: {
        ...databaseSnapshot,
        runtime,
        fetchedAtMs: Date.now(),
      },
    },
    { status: 200, headers: PRIVATE_HEADERS }
  );
}
