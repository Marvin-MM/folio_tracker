import { notFound } from "next/navigation";
import { connection } from "next/server";
import { GuestOperationRunner } from "@/components/operations/guest-operation-runner";
import { PublicChrome } from "@/components/operations/public-chrome";
import { getOptionalSession } from "@/server/dal/auth-guard";
import { NotFoundError } from "@repo/core/dal/errors";
import { resolveOperationAccess } from "@repo/core/dal/operation-auth";
import { operationsSocialRepository } from "@repo/core/dal/operations-social";
import { getCachedPublicOperationBySlug } from "@/server/dal/public-operations-cache";
import { requireWorkspacePageSession } from "@/server/dal/page-session";
import { operationPreviewPath } from "@/lib/discovery-path";

export async function OperationPreview({
  params,
  searchParams,
  workspace = false,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ token?: string | string[] }>;
  workspace?: boolean;
}) {
  await connection();
  const [{ slug }, { token }, session] = await Promise.all([
    params,
    searchParams,
    workspace ? requireWorkspacePageSession() : getOptionalSession(),
  ]);

  const sessionUserId = session && !session.user.isSuspended ? session.user.id : null;
  const cleanToken = typeof token === "string" ? token.trim() : "";

  async function getPreview() {
    if (cleanToken) {
      try {
        const access = await resolveOperationAccess({ slug, sessionUserId, unlistedToken: cleanToken });
        const dto = await operationsSocialRepository.getAuthorizedOperationPreview(access);
        if (!dto) notFound();
        return { dto, isOwner: access.role === "owner" };
      } catch (error) {
        if (error instanceof NotFoundError) notFound();
        throw error;
      }
    }
    const dto = await getCachedPublicOperationBySlug(slug);
    if (!dto) notFound();
    return { dto, isOwner: sessionUserId === dto.creator.id };
  }
  const { dto, isOwner } = await getPreview();
  const runner = (
    <GuestOperationRunner
      operation={dto}
      isAuthenticated={Boolean(sessionUserId)}
      isOwner={isOwner}
      unlistedToken={cleanToken || null}
      workspace={workspace}
    />
  );
  if (workspace) return runner;
  const path = operationPreviewPath(dto.slug);
  return (
    <PublicChrome
      activeNav="operation"
      isAuthenticated={Boolean(sessionUserId)}
      callbackPath={cleanToken ? `${path}?token=${encodeURIComponent(cleanToken)}` : path}
    >
      {runner}
    </PublicChrome>
  );
}
