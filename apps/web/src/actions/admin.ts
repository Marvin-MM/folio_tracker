"use server";

import { headers } from "next/headers";
import { z } from "zod";
import type { AdminInngestSyncResultDto } from "@repo/contracts";
import {
  actionErr,
  actionOk,
  mapErrorToActionResult,
  type ActionResult,
} from "@/actions/types";
import type { SweepExpiredSummary } from "@repo/core/dal/admin-repository";
import { requireAdmin } from "@/server/dal/auth-guard";
import { operationsSocialRepository } from "@repo/core/dal/operations-social";
import { invalidatePublicOperationTags } from "@/server/dal/public-operations-cache";
import { userRepository } from "@repo/core/dal/user-repository";
import type { AdminRoleSyncResult } from "@repo/core/services/admin-role-sync";
import { syncInngestAppNow } from "@/server/inngest/sync";
import { adminService } from "@/server/services/admin-service";

const targetUserSchema = z.object({
  userId: z.string().trim().min(1, "User ID is required."),
});

const toggleSuspensionSchema = z.object({
  userId: z.string().trim().min(1, "User ID is required."),
  suspended: z.boolean(),
});

export async function adminReconcileOutboxAction(): Promise<
  ActionResult<{ reconciledCount: number }>
> {
  try {
    const { user } = await requireAdmin();
    const result = await adminService.reconcileOutboxNow(user.id);
    // Client freshness is driven by TanStack Query `invalidate(["admin"])` so
    // Next.js 16's client Router Cache stays warm for instant exit navigation.
    return actionOk(result);
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

const outboxCursorSchema = z.object({
  id: z.string().min(1).max(512),
  createdAt: z.number().int().nonnegative(),
}).optional();

export async function adminRetryNotificationQuarantineAction(cursor?: z.input<typeof outboxCursorSchema>) {
  const parsed = outboxCursorSchema.safeParse(cursor);
  if (!parsed.success) {
    return actionErr("VALIDATION_ERROR", "Invalid notification quarantine cursor.");
  }
  try {
    const { user } = await requireAdmin();
    return actionOk(await adminService.retryQuarantinedNotifications(user.id, parsed.data));
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function adminPurgeNotificationQuarantineAction() {
  try {
    const { user } = await requireAdmin();
    return actionOk(await adminService.purgeQuarantinedNotifications(user.id));
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function adminSweepExpiredAction(): Promise<
  ActionResult<SweepExpiredSummary>
> {
  try {
    const { user } = await requireAdmin();
    const result = await adminService.sweepExpiredRecordsNow(user.id);
    return actionOk(result);
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function adminSyncRolesAction(): Promise<
  ActionResult<AdminRoleSyncResult>
> {
  try {
    const { user } = await requireAdmin();
    const result = await adminService.syncAdminRolesNow(user.id);
    return actionOk(result);
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function adminSyncInngestFunctionsAction(): Promise<
  ActionResult<AdminInngestSyncResultDto>
> {
  try {
    const { user } = await requireAdmin();
    let requestOrigin: string | null = null;
    try {
      const hdrs = await headers();
      const host = hdrs.get("x-forwarded-host") || hdrs.get("host");
      if (host) {
        const proto = hdrs.get("x-forwarded-proto") || "https";
        requestOrigin = `${proto}://${host}`;
      }
    } catch {
      requestOrigin = null;
    }
    const result = await syncInngestAppNow({ requestOrigin });
    await adminService.recordInngestSyncAudit(user.id, result).catch(() => null);
    return actionOk(result);
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function adminRevokeUserSessionsAction(
  input: z.input<typeof targetUserSchema>
): Promise<ActionResult<{ revokedSessions: number; targetEmail: string }>> {
  const parsed = targetUserSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid user."
    );
  }

  try {
    const { user } = await requireAdmin();
    const result = await adminService.revokeUserSessions(
      user.id,
      parsed.data.userId
    );
    return actionOk(result);
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function adminToggleUserSuspensionAction(
  input: z.input<typeof toggleSuspensionSchema>
): Promise<
  ActionResult<{
    userId: string;
    email: string;
    isSuspended: boolean;
    revokedSessions: number;
  }>
> {
  const parsed = toggleSuspensionSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr(
      "VALIDATION_ERROR",
      parsed.error.issues[0]?.message ?? "Invalid suspension request."
    );
  }

  try {
    const { user } = await requireAdmin();
    const result = await adminService.setUserSuspension(
      user.id,
      parsed.data.userId,
      parsed.data.suspended
    );
    const [targetProfile, publicSlugs] = await Promise.all([
      userRepository.getById(parsed.data.userId),
      operationsSocialRepository.listPublicSlugsForOwner(parsed.data.userId),
    ]);
    invalidatePublicOperationTags({
      ownerHandle: targetProfile?.handle ?? null,
      extraSlugs: publicSlugs,
      affectsExplore: publicSlugs.length > 0,
    });
    return actionOk(result);
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}
