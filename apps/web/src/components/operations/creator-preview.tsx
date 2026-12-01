import { notFound } from "next/navigation";
import { connection } from "next/server";
import { CreatorProfileView } from "@/components/operations/creator-profile-view";
import { PublicChrome } from "@/components/operations/public-chrome";
import { getOptionalSession } from "@/server/dal/auth-guard";
import { getCachedPublicCreatorProfile } from "@/server/dal/public-operations-cache";
import { operationSocialService } from "@repo/core/services/operation-social-service";
import { requireWorkspacePageSession } from "@/server/dal/page-session";
import { creatorProfilePath } from "@/lib/discovery-path";

export async function CreatorPreview({ params, workspace = false }: {
  params: Promise<{ handle: string }>;
  workspace?: boolean;
}) {
  await connection();
  const [{ handle }, session] = await Promise.all([
    params,
    workspace ? requireWorkspacePageSession() : getOptionalSession(),
  ]);
  const profile = await getCachedPublicCreatorProfile(handle);

  if (!profile) {
    notFound();
  }

  const viewerUserId =
    session && !session.user.isSuspended ? session.user.id : null;
  const initialIsFollowing =
    viewerUserId && viewerUserId !== profile.creator.id
      ? await operationSocialService.isFollowing(viewerUserId, profile.creator.id)
      : false;

  const view = (
    <CreatorProfileView
      profile={profile}
      viewerUserId={viewerUserId}
      initialIsFollowing={initialIsFollowing}
      workspace={workspace}
    />
  );
  if (workspace) return view;
  return (
    <PublicChrome
      activeNav="profile"
      isAuthenticated={Boolean(viewerUserId)}
      callbackPath={creatorProfilePath(profile.creator.handle)}
    >
      {view}
    </PublicChrome>
  );
}
