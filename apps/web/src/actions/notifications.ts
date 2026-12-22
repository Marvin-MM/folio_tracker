"use server";

import { z } from "zod";
import { isAllowedWebPushEndpoint } from "@/lib/web-push-endpoint";
import { requireSession } from "@/server/dal/auth-guard";
import { notificationRepository } from "@repo/core/dal/notification-repository";
import { nudgeRepository } from "@repo/core/dal/nudge-repository";
import type { PushSubscriptionRecord } from "@repo/db/schema";
import type { NotificationDispatchResult } from "@repo/core/providers/notification-channel";
import { notificationService } from "@repo/core/services/notification-service";
import {
  actionErr,
  actionOk,
  mapErrorToActionResult,
  type ActionResult,
} from "./types";

const pushEndpointSchema = z
  .string()
  .url()
  .max(2048)
  .refine(isAllowedWebPushEndpoint, {
    message: "Push subscription endpoint must use a trusted HTTPS push service.",
  });

const savePushSubscriptionSchema = z.object({
  endpoint: pushEndpointSchema,
  p256dh: z.string().min(1).max(512),
  auth: z.string().min(1).max(512),
  userAgent: z.string().max(512).nullable().optional(),
});

const syncPushSubscriptionSchema = savePushSubscriptionSchema.extend({
  /** The endpoint this browser last enrolled for this user, if any. */
  previousEndpoint: z.string().url().max(2048).nullable(),
});

const removePushSubscriptionSchema = z.object({
  endpoint: z.string().url().max(2048),
});

const markNotificationReadSchema = z.object({
  notificationId: z.string().min(1),
});

export async function savePushSubscriptionAction(
  input: z.input<typeof savePushSubscriptionSchema>
): Promise<
  ActionResult<
    Pick<PushSubscriptionRecord, "id" | "endpoint" | "userAgent" | "createdAt">
  >
> {
  const parsed = savePushSubscriptionSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr("VALIDATION_ERROR", "Invalid push subscription payload.");
  }

  try {
    const { user } = await requireSession();
    const saved = await notificationRepository.upsertPushSubscription({
      userId: user.id,
      endpoint: parsed.data.endpoint,
      p256dh: parsed.data.p256dh,
      auth: parsed.data.auth,
      userAgent: parsed.data.userAgent ?? null,
    });
    // Lazily enroll first-time push subscribers into Daily Smart Nudges
    // (ON CONFLICT DO NOTHING strictly preserves prior manual opt-outs).
    await nudgeRepository.ensureUserPreferences(user.id);
    const { id, endpoint, userAgent, createdAt } = saved;
    return actionOk({ id, endpoint, userAgent, createdAt });
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

/**
 * Keeps an enrolled browser enrolled after its subscription was replaced. A
 * browser that never enrolled (or was signed out or turned off) is left alone.
 */
export async function syncPushSubscriptionAction(
  input: z.input<typeof syncPushSubscriptionSchema>
): Promise<ActionResult<{ status: "current" | "refreshed" | "not_enrolled" }>> {
  const parsed = syncPushSubscriptionSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr("VALIDATION_ERROR", "Invalid push subscription payload.");
  }

  try {
    const { user } = await requireSession();
    const { previousEndpoint, endpoint, p256dh, auth, userAgent } = parsed.data;
    const known = await notificationRepository.listPushSubscriptionsForUser(user.id);
    if (known.some((row) => row.endpoint === endpoint)) return actionOk({ status: "current" });
    if (!previousEndpoint) return actionOk({ status: "not_enrolled" });
    // The old row is often already gone: push services answer 410 as soon as they rotate an endpoint.
    await notificationRepository.upsertPushSubscription({ userId: user.id, endpoint, p256dh, auth, userAgent: userAgent ?? null });
    await notificationRepository.deletePushSubscriptionForUser(user.id, previousEndpoint);
    return actionOk({ status: "refreshed" });
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function removePushSubscriptionAction(
  input: z.input<typeof removePushSubscriptionSchema>
): Promise<ActionResult<{ removed: boolean }>> {
  const parsed = removePushSubscriptionSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr("VALIDATION_ERROR", "Invalid subscription endpoint.");
  }

  try {
    const { user } = await requireSession();
    await notificationRepository.deletePushSubscriptionForUser(
      user.id,
      parsed.data.endpoint
    );
    return actionOk({ removed: true });
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function sendTestReminderAction(): Promise<
  ActionResult<{ results: NotificationDispatchResult[] }>
> {
  try {
    const { user } = await requireSession();
    const results = await notificationService.sendTestReminder(
      user.id,
      user.timezone || "UTC"
    );
    return actionOk({ results });
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function markNotificationReadAction(
  input: z.input<typeof markNotificationReadSchema>
): Promise<ActionResult<{ marked: boolean }>> {
  const parsed = markNotificationReadSchema.safeParse(input);
  if (!parsed.success) {
    return actionErr("VALIDATION_ERROR", "Invalid notification identifier.");
  }

  try {
    const { user } = await requireSession();
    const marked = await notificationRepository.markRead(
      user.id,
      parsed.data.notificationId
    );
    return actionOk({ marked });
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}

export async function markAllNotificationsReadAction(): Promise<
  ActionResult<{ count: number }>
> {
  try {
    const { user } = await requireSession();
    const count = await notificationRepository.markAllRead(user.id);
    return actionOk({ count });
  } catch (error) {
    return mapErrorToActionResult(error);
  }
}
