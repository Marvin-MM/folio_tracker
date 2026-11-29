export const WORKSPACE_EXPLORE = "/app/operations?tab=explore";

export function operationPreviewPath(slug: string, workspace = false) {
  return `${workspace ? "/app/explore" : ""}/ops/${encodeURIComponent(slug)}`;
}

export function creatorProfilePath(handle: string, workspace = false) {
  return `${workspace ? "/app/explore" : ""}/u/${encodeURIComponent(handle)}`;
}
