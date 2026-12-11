import { createECDH } from "node:crypto";
import { sendNotification, setVapidDetails } from "web-push";
import {
  notificationRepository,
  type NotificationRepository,
} from "@repo/core/dal/notification-repository";
import type { PushSubscriptionRecord } from "@repo/db/schema";
import type {
  NotificationChannel,
  NotificationDispatchResult,
  NotificationPayload,
} from "@repo/core/providers/notification-channel";

export type VapidStatus = "ready" | "missing" | "invalid";

export interface PushSendOptions {
  ttlSeconds?: number;
  urgency?: "very-low" | "low" | "normal" | "high";
}

export interface PushTransport {
  configuration(): VapidStatus;
  send(
    subscription: {
      endpoint: string;
      keys: { p256dh: string; auth: string };
    },
    serializedPayload: string,
    options?: PushSendOptions
  ): Promise<void>;
}

function getHttpStatusCode(error: unknown): number | null {
  if (
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    typeof (error as { statusCode: unknown }).statusCode === "number"
  ) {
    return (error as { statusCode: number }).statusCode;
  }
  return null;
}

export class WebPushTransport implements PushTransport {
  private status?: VapidStatus;

  configuration(): VapidStatus {
    if (this.status) return this.status;
    const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim();
    const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
    const subject = process.env.VAPID_SUBJECT?.trim() || "mailto:notifications@example.com";
    if (!publicKey && !privateKey) {
      this.status = "missing";
      return this.status;
    }

    try {
      if (!publicKey || !privateKey) throw new Error("Incomplete VAPID pair");
      const pair = createECDH("prime256v1");
      pair.setPrivateKey(Buffer.from(privateKey, "base64url"));
      if (pair.getPublicKey().toString("base64url") !== publicKey) {
        throw new Error("Mismatched VAPID pair");
      }
      setVapidDetails(subject, publicKey, privateKey);
      this.status = "ready";
    } catch {
      // The provider's exception may contain the configured subject or keys.
      console.error("Invalid Web Push VAPID configuration.");
      this.status = "invalid";
    }
    return this.status;
  }

  async send(
    subscription: {
      endpoint: string;
      keys: { p256dh: string; auth: string };
    },
    serializedPayload: string,
    options?: PushSendOptions
  ): Promise<void> {
    if (this.configuration() !== "ready") {
      throw new Error("VAPID credentials are not configured.");
    }
    await sendNotification(subscription, serializedPayload, {
      timeout: 10_000,
      TTL: options?.ttlSeconds ?? 43_200,
      urgency: options?.urgency ?? "high",
    });
  }
}

export const webPushTransport = new WebPushTransport();

export class WebPushNotificationChannel implements NotificationChannel {
  readonly name = "web_push";

  constructor(
    private readonly repo: NotificationRepository = notificationRepository,
    private readonly transport: PushTransport = webPushTransport
  ) {}

  async send(
    payload: NotificationPayload
  ): Promise<NotificationDispatchResult> {
    const status = this.transport.configuration();
    if (status !== "ready") {
      return {
        channel: this.name,
        delivered: false,
        skipped: true,
        detail: status === "invalid" ? "VAPID configuration is invalid." : "VAPID keys not configured.",
      };
    }

    const subscriptions: PushSubscriptionRecord[] =
      await this.repo.listPushSubscriptionsForUser(payload.userId);

    if (subscriptions.length === 0) {
      return {
        channel: this.name,
        delivered: false,
        skipped: true,
        detail: "No active push subscriptions.",
      };
    }

    const serialized = JSON.stringify({
      title: payload.title,
      body: payload.body,
      deepLink: payload.deepLink,
      url: payload.url ?? payload.deepLink,
      tag: payload.tag ?? null,
      data: payload.data ?? null,
      reminderId: payload.reminderId ?? null,
      entityType: payload.entityType,
      entityId: payload.entityId,
      deliveryKey: payload.deliveryKey,
    });

    const isSystemNudge =
      payload.type === "system_nudge" || payload.type === "system_nudge_test";
    const sendOptions: PushSendOptions = {
      // 12h TTL ensures mobile devices waking from Doze/standby still receive deliveries.
      // Explicit reminders use high urgency; daily nudges use normal urgency.
      ttlSeconds: isSystemNudge ? 21_600 : 43_200,
      urgency: isSystemNudge ? "normal" : "high",
    };

    const settled = await Promise.allSettled(
      subscriptions.map((sub) =>
        this.transport.send(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          serialized,
          sendOptions
        )
      )
    );

    const removedDeviceIds: string[] = [];
    const retryableErrors: unknown[] = [];
    const rejectedStatuses = new Set<number>();
    let successCount = 0;

    for (let i = 0; i < settled.length; i++) {
      const outcome = settled[i]!;
      const sub = subscriptions[i]!;

      if (outcome.status === "fulfilled") {
        successCount += 1;
        continue;
      }

      const statusCode = getHttpStatusCode(outcome.reason);
      if (statusCode === 404 || statusCode === 410) {
        if (await this.repo.pruneExpiredDevice(sub)) removedDeviceIds.push(sub.id);
      } else if (statusCode === null || statusCode === 429 || statusCode >= 500) {
        retryableErrors.push(outcome.reason);
      } else {
        rejectedStatuses.add(statusCode);
      }
    }

    // Re-throw transient push service failures (5xx / 429 / network) when no
    // subscription succeeded so Inngest exponential retries can recover cleanly.
    if (successCount === 0 && retryableErrors.length > 0) {
      throw new Error("Transient Web Push delivery failure.");
    }

    return {
      channel: this.name,
      delivered: successCount > 0,
      removedDeviceIds,
      detail: [
        `Push service accepted ${successCount} of ${subscriptions.length} devices.`,
        removedDeviceIds.length
          ? "Expired devices were removed. Enable push again on those devices."
          : "",
        rejectedStatuses.size
          ? `Push service returned HTTP ${[...rejectedStatuses].join(", ")}. Check the deployed VAPID credentials and re-enable this device.`
          : "",
      ]
        .filter(Boolean)
        .join(" "),
    };
  }
}
