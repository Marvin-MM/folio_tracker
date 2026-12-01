import { exhaustedPushResult } from "@/server/inngest/functions/push-fallback";
import {
  INNGEST_CONCURRENCY_LIMIT,
  inngest,
} from "@repo/core/inngest-client";
import { testReminderEvent } from "@/server/inngest/events";
import { EmailNotificationChannel } from "@repo/core/providers/channels/email-notification-channel";
import { InAppNotificationChannel } from "@repo/core/providers/channels/in-app-notification-channel";
import { WebPushNotificationChannel } from "@repo/core/providers/channels/web-push-notification-channel";
import type { NotificationPayload } from "@repo/core/providers/notification-channel";

const inAppChannel = new InAppNotificationChannel();
const webPushChannel = new WebPushNotificationChannel();
const emailChannel = new EmailNotificationChannel();

export const sendTestReminderFn = inngest.createFunction(
  {
    id: "send-test-reminder",
    retries: 4,
    concurrency: { limit: INNGEST_CONCURRENCY_LIMIT },
    triggers: [testReminderEvent],
  },
  async ({ event, step }) => {
    const payload: NotificationPayload = {
      userId: event.data.userId,
      type: "reminder.test",
      title: "Test reminder from Folio",
      body: "Durable multi-channel reminder delivery is active.",
      entityType: "test",
      entityId: "test-reminder",
      deliveryKey: event.id,
      deepLink: "/app/settings/notifications",
      remindAt: event.ts,
      timezone: event.data.timezone,
    };

    const inApp = await step.run("test-in-app", () => inAppChannel.send(payload));
    const push = await step
      .run("test-web-push", () => webPushChannel.send(payload))
      .catch(exhaustedPushResult);
    const email = await step.run("test-email", () =>
      emailChannel.send({ ...payload, pushDelivered: push.delivered })
    );

    return { channels: [inApp, push, email] };
  }
);
