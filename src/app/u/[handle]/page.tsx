import { PublicPage } from "@/components/pwa/public-page";
import { CreatorPreview } from "@/components/operations/creator-preview";
import { Suspense } from "react";
import type { Metadata } from "next";
import { CreatorProfileSkeleton } from "@/components/operations/preview-skeletons";
import { getCachedPublicCreatorProfile } from "@/server/dal/public-operations-cache";

interface CreatorProfilePageProps {
  params: Promise<{ handle: string }>;
}

export async function generateMetadata({
  params,
}: CreatorProfilePageProps): Promise<Metadata> {
  const { handle } = await params;
  const profile = await getCachedPublicCreatorProfile(handle);
  if (!profile) {
    return { title: "Creator Not Found" };
  }
  return {
    title: `${profile.creator.name} (@${profile.creator.handle})`,
    description:
      profile.creator.bio ??
      `Public operation blueprints shared by ${profile.creator.name} (@${profile.creator.handle}) on Folio.`,
    alternates: {
      canonical: `/u/${profile.creator.handle}`,
    },
  };
}

function PublicCreatorSkeleton() {
  return (
    <div className="min-h-screen bg-background">
      <div className="h-12 border-b border-border" />
      <CreatorProfileSkeleton />
    </div>
  );
}

export default function CreatorProfilePage({ params }: CreatorProfilePageProps) {
  return (
    <PublicPage>
      <Suspense fallback={<PublicCreatorSkeleton />}>
        <CreatorPreview params={params} />
      </Suspense>
    </PublicPage>
  );
}
