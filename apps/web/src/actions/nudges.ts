"use server";

import { revalidatePath } from "next/cache";
import {
  adminNudgePeriodSchema,
  previewNudgeOptionsSchema,
  updateNudgePreferencesSchema,
  type AdminManualTickResultDto,
  type AdminNudgeAnalyticsDto,
  type AdminNudgeDryRunDto,
  type AdminNudgePeriodInput,
  type AdminPipelineDiagnosticsDto,
  type AdminReconcileRemindersResultDto,
  type NudgePreviewDto,
  type PreviewNudgeOptionsInput,
  type UpdateNudgePreferencesInput,
  type UserNudgePreferencesDto,
  type UserNudgeStatusDto,
} from "@repo/contracts";
import type { NotificationDispatchResult } from "@repo/core/providers/notification-channel";
import { defaultCronHeartbeatTracker } from "@repo/core/providers/cron-heartbeat";
import { reconcileNotifications } from "@repo/core/services/notification-outbox";
import {
  DEFAULT_OUTBOX_MIN_AGE_MS,
  DEFAULT_SWEEPER_BATCH_SIZE,
  reminderService,
} from "@repo/core/services/reminder-service";
import { systemNudgeService } from "@repo/core/services/system-nudge-service";
import { requireAdmin, requireSession } from "@/server/dal/auth-guard";
import {
  actionErr,
  actionOk,
  mapErrorToActionResult,
  type ActionResult,
} from "./types";

export async function updateNudgePreferencesAction(
  input: UpdateNudgePreferencesInput
): Promise<
  ActionResult<{
    preferences: UserNudgePreferencesDto;
    preview: NudgePreviewDto;
    status: UserNudgeStatusDto;
  }>
> {
  const parsed = updateNudgePreferencesSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr(
      "VALIDATION_ERROR",
      "Invalid daily smart nudge preferences."
    );
  }

  try {
    const { user } = await requireSession();
    const preferences = await systemNudgeService.updatePreferences(
      user.id,
      parsed.data
    );
    const [preview, status] = await Promise.all([
      systemNudgeService.previewNudgeForUser(user.id, {
        tone: preferences.tone,
        privacyMode: preferences.privacyMode,
      }),
      systemNudgeService.getUserDeliveryStatus(user.id),
    ]);
    revalidatePath("/app/settings/notifications");
    return actionOk({ preferences, preview, status });
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function resumeDailyNudgesAction(): Promise<
  ActionResult<{
    preferences: UserNudgePreferencesDto;
    status: UserNudgeStatusDto;
  }>
> {
  try {
    const { user } = await requireSession();
    const preferences = await systemNudgeService.resumeAutoPaused(user.id);
    const status = await systemNudgeService.getUserDeliveryStatus(user.id);
    revalidatePath("/app/settings/notifications");
    return actionOk({ preferences, status });
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function previewDailyNudgeAction(
  input: PreviewNudgeOptionsInput = {}
): Promise<ActionResult<{ preview: NudgePreviewDto }>> {
  const parsed = previewNudgeOptionsSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr("VALIDATION_ERROR", "Invalid preview options.");
  }

  try {
    const { user } = await requireSession();
    const preview = await systemNudgeService.previewNudgeForUser(
      user.id,
      parsed.data
    );
    return actionOk({ preview });
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function sendTestSystemNudgeAction(): Promise<
  ActionResult<{
    preview: NudgePreviewDto;
    result: NotificationDispatchResult;
  }>
> {
  try {
    const { user } = await requireSession();
    const outcome = await systemNudgeService.sendTestSystemNudge(user.id);
    return actionOk(outcome);
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function getAdminNudgeAnalyticsAction(
  input: AdminNudgePeriodInput = { days: 7 }
): Promise<ActionResult<AdminNudgeAnalyticsDto>> {
  const parsed = adminNudgePeriodSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr("VALIDATION_ERROR", "Period must be 7 or 30 days.");
  }

  try {
    await requireAdmin();
    const data = await systemNudgeService.getAdminAnalytics(parsed.data.days);
    return actionOk(data);
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function runAdminNudgeDryRunAction(): Promise<
  ActionResult<AdminNudgeDryRunDto>
> {
  try {
    await requireAdmin();
    const result = await systemNudgeService.runAdminDryRun();
    return actionOk(result);
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function getAdminPipelineDiagnosticsAction(): Promise<
  ActionResult<AdminPipelineDiagnosticsDto>
> {
  try {
    await requireAdmin();
    const diagnostics = await systemNudgeService.getAdminPipelineDiagnostics();
    return actionOk(diagnostics);
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function runAdminNudgeTickNowAction(): Promise<
  ActionResult<{
    tick: AdminManualTickResultDto;
    diagnostics: AdminPipelineDiagnosticsDto;
  }>
> {
  try {
    await requireAdmin();
    const executedAtMs = Date.now();
    let candidatesChecked = 0;
    let delivered = 0;
    let failedExpired = 0;
    let skipped = 0;
    let alreadyClaimed = 0;
    let transientErrors = 0;
    let cursor: string | null = null;

    for (let page = 0; page < 25; page++) {
      const batch = await systemNudgeService.dispatchBatchPage({
        limit: 200,
        afterUserId: cursor,
        nowMs: executedAtMs,
      });
      candidatesChecked += batch.candidatesChecked;
      delivered += batch.delivered;
      failedExpired += batch.failedExpired;
      skipped += batch.skipped;
      alreadyClaimed += batch.alreadyClaimed;
      transientErrors += batch.transientErrors;
      cursor = batch.lastUserId;
      if (batch.candidatesChecked < 200 || !cursor) break;
    }

    await defaultCronHeartbeatTracker.record("system-daily-nudge-dispatcher", {
      status: "ok",
      nowMs: executedAtMs,
      summary: `manual: checked=${candidatesChecked}, delivered=${delivered}, skipped=${skipped}`,
    });

    const diagnostics = await systemNudgeService.getAdminPipelineDiagnostics();
    revalidatePath("/app/admin/nudges");
    return actionOk({
      tick: {
        executedAtMs,
        candidatesChecked,
        delivered,
        failedExpired,
        skipped,
        alreadyClaimed,
        transientErrors,
      },
      diagnostics,
    });
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function reconcilePendingRemindersNowAction(): Promise<
  ActionResult<{
    reconcile: AdminReconcileRemindersResultDto;
    diagnostics: AdminPipelineDiagnosticsDto;
  }>
> {
  try {
    await requireAdmin();
    const executedAtMs = Date.now();
    const [reconciledReminders, notifResult] = await Promise.all([
      reminderService.reconcileUndispatchedBatch(
        DEFAULT_SWEEPER_BATCH_SIZE,
        0
      ),
      reconcileNotifications(undefined, undefined, {
        cutoff: executedAtMs - DEFAULT_OUTBOX_MIN_AGE_MS,
      }),
    ]);

    await defaultCronHeartbeatTracker.record(
      "reconcile-undispatched-reminders",
      {
        status: "ok",
        nowMs: executedAtMs,
        summary: `manual: reminders=${reconciledReminders}, notifications=${notifResult.delivered}`,
      }
    );

    const diagnostics = await systemNudgeService.getAdminPipelineDiagnostics();
    revalidatePath("/app/admin/nudges");
    return actionOk({
      reconcile: {
        executedAtMs,
        reconciledReminders,
        reconciledNotifications: notifResult.delivered,
      },
      diagnostics,
    });
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}
