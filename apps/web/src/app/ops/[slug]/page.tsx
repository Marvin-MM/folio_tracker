import { PublicPage } from "@/components/pwa/public-page";
import { OperationPreview } from "@/components/operations/operation-preview";
import { Suspense } from "react";
import type { Metadata } from "next";
import { OperationPreviewSkeleton } from "@/components/operations/preview-skeletons";
import { getCachedPublicOperationBySlug } from "@/server/dal/public-operations-cache";

interface PublicOperationPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ token?: string }>;
}

export async function generateMetadata({
  params,
  searchParams,
}: PublicOperationPageProps): Promise<Metadata> {
  const [{ slug }, { token }] = await Promise.all([params, searchParams]);

  // Never index or leak metadata for unlisted token URLs
  if (token) {
    return {
      title: "Unlisted Operation",
      robots: {
        index: false,
        follow: false,
        nocache: true,
      },
    };
  }

  const operation = await getCachedPublicOperationBySlug(slug);
  if (!operation) {
    return {
      title: "Operation Not Found",
      robots: {
        index: false,
        follow: false,
      },
    };
  }

  return {
    title: operation.title,
    description:
      operation.summary ||
      `${operation.title} — ${operation.version.steps.length}-step operation blueprint on Folio.`,
    alternates: {
      canonical: `/ops/${operation.slug}`,
    },
    openGraph: {
      title: operation.title,
      description:
        operation.summary ||
        `${operation.version.steps.length}-step operation blueprint on Folio.`,
      url: `/ops/${operation.slug}`,
      type: "article",
    },
  };
}

function PublicOperationSkeleton() {
  return (
    <div className="min-h-screen bg-background">
      <div className="h-12 border-b border-border" />
      <OperationPreviewSkeleton />
    </div>
  );
}

export default function PublicOperationPage({
  params,
  searchParams,
}: PublicOperationPageProps) {
  return (
    <PublicPage>
      <Suspense fallback={<PublicOperationSkeleton />}>
        <OperationPreview params={params} searchParams={searchParams} />
      </Suspense>
    </PublicPage>
  );
}
