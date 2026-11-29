import { Skeleton } from "@/components/ui/skeleton";

export function OperationPreviewSkeleton() {
  return (
    <div role="status" className="mx-auto w-full max-w-4xl space-y-5 px-4 py-6 md:px-6">
      <span className="sr-only">Loading operation preview</span>
      <Skeleton className="h-32 w-full rounded-lg" />
      <Skeleton className="h-64 w-full rounded-lg" />
    </div>
  );
}

export function CreatorProfileSkeleton() {
  return (
    <div role="status" className="mx-auto w-full max-w-4xl space-y-6 px-4 py-6 md:px-6">
      <span className="sr-only">Loading creator profile</span>
      <Skeleton className="h-28 w-full rounded-lg" />
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <Skeleton className="h-40 rounded-lg" />
        <Skeleton className="h-40 rounded-lg" />
      </div>
    </div>
  );
}
