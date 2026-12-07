"use server";

import { revalidatePath } from "next/cache";
import {
  adminNudgePeriodSchema,
  previewNudgeOptionsSchema,
  updateNudgePreferencesSchema,
  type AdminNudgeAnalyticsDto,
  type AdminNudgeDryRunDto,
  type AdminNudgePeriodInput,
  type NudgePreviewDto,
  type PreviewNudgeOptionsInput,
  type UpdateNudgePreferencesInput,
  type UserNudgePreferencesDto,
} from "@repo/contracts";
import type { NotificationDispatchResult } from "@repo/core/providers/notification-channel";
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
    const preview = await systemNudgeService.previewNudgeForUser(user.id, {
      tone: preferences.tone,
      privacyMode: preferences.privacyMode,
    });
    revalidatePath("/app/settings/notifications");
    return actionOk({ preferences, preview });
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function resumeDailyNudgesAction(): Promise<
  ActionResult<{ preferences: UserNudgePreferencesDto }>
> {
  try {
    const { user } = await requireSession();
    const preferences = await systemNudgeService.resumeAutoPaused(user.id);
    revalidatePath("/app/settings/notifications");
    return actionOk({ preferences });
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
