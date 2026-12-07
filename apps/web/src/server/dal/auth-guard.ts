import { cache } from "react";
import { headers } from "next/headers";
import { db, type AppDatabase } from "@repo/db";
import {
  assertProjectRole,
  canUserReadAllNotes,
  canUserReadEntity,
  createDrizzleMembershipLookup,
  queryLiveUserShellStatus,
  type LiveUserShellStatus,
  type ProjectMembershipLookup,
} from "@repo/core/dal/authorization";
import { ForbiddenError, UnauthorizedError } from "@repo/core/dal/errors";
import { ensureAdminRolesSyncedForCurrentEnv } from "@repo/core/services/admin-role-sync";
import { auth, type BetterAuthSession } from "@/server/auth";
import { scheduleActivityHeartbeat } from "@/server/services/activity-heartbeat";

export {
  assertProjectRole,
  canUserReadAllNotes,
  canUserReadEntity,
  createDrizzleMembershipLookup,
  queryLiveUserShellStatus,
  type LiveUserShellStatus,
  type ProjectMembershipLookup,
};

export interface AuthenticatedContext {
  session: BetterAuthSession["session"];
  user: BetterAuthSession["user"];
}

export interface SessionResolver {
  getSession(): Promise<BetterAuthSession | null>;
}

const getCachedDefaultSession = cache(
  async (): Promise<BetterAuthSession | null> => {
    const requestHeaders = await headers();
    return auth.api.getSession({ headers: requestHeaders });
  }
);

const defaultSessionResolver: SessionResolver = {
  getSession() {
    return getCachedDefaultSession();
  },
};

export async function getOptionalSession(
  resolver: SessionResolver = defaultSessionResolver
): Promise<AuthenticatedContext | null> {
  const result = await resolver.getSession();

  if (!result || !result.session || !result.user) {
    return null;
  }

  return {
    session: result.session,
    user: result.user,
  };
}

export async function requireSession(
  resolver: SessionResolver = defaultSessionResolver
): Promise<AuthenticatedContext> {
  const result = await getOptionalSession(resolver);

  if (!result) {
    throw new UnauthorizedError();
  }

  if (result.user.isSuspended) {
    throw new ForbiddenError("This account has been suspended.");
  }

  scheduleActivityHeartbeat(result.user.id);

  return result;
}

const getCachedDefaultUserShellStatus = cache(
  (userId: string): Promise<LiveUserShellStatus> =>
    queryLiveUserShellStatus(userId, db, process.env.ADMIN_EMAILS)
);

export async function resolveLiveUserShellStatus(
  userId: string,
  database: AppDatabase = db,
  rawAdminEnv: string | undefined = process.env.ADMIN_EMAILS
): Promise<LiveUserShellStatus> {
  if (database === db && rawAdminEnv === process.env.ADMIN_EMAILS) {
    return getCachedDefaultUserShellStatus(userId);
  }
  return queryLiveUserShellStatus(userId, database, rawAdminEnv);
}

export async function resolveLiveAdminStatus(
  userId: string,
  database: AppDatabase = db,
  rawAdminEnv: string | undefined = process.env.ADMIN_EMAILS
): Promise<{
  isAdmin: boolean;
  isSuspended: boolean;
  email: string | null;
}> {
  const status = await resolveLiveUserShellStatus(userId, database, rawAdminEnv);
  return {
    isAdmin: status.isAdmin,
    isSuspended: status.isSuspended,
    email: status.email,
  };
}

export async function requireAdmin(
  resolver: SessionResolver = defaultSessionResolver,
  database: AppDatabase = db,
  rawAdminEnv: string | undefined = process.env.ADMIN_EMAILS
): Promise<AuthenticatedContext> {
  const authContext = await requireSession(resolver);
  if (database === db && rawAdminEnv === process.env.ADMIN_EMAILS) {
    await ensureAdminRolesSyncedForCurrentEnv(database).catch(() => null);
  }
  const status = await resolveLiveAdminStatus(
    authContext.user.id,
    database,
    rawAdminEnv
  );

  if (status.isSuspended) {
    throw new ForbiddenError("This account has been suspended.");
  }

  if (!status.isAdmin) {
    throw new ForbiddenError("Administrator access required.");
  }

  return authContext;
}
