import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { loginUrlFor, WORKSPACE_PATH_HEADER } from "@/lib/redirect";
import { requireSession } from "./auth-guard";
import { ForbiddenError, UnauthorizedError } from "@repo/core/dal/errors";

export async function redirectToWorkspaceLogin(): Promise<never> {
  redirect(loginUrlFor((await headers()).get(WORKSPACE_PATH_HEADER)));
}

export async function requireWorkspacePageSession() {
  try {
    return await requireSession();
  } catch (error) {
    if (error instanceof UnauthorizedError) return redirectToWorkspaceLogin();
    if (error instanceof ForbiddenError) redirect("/login?error=suspended");
    throw error;
  }
}
