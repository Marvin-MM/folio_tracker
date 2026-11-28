import {
  notificationRepository,
  type NotificationRepository,
} from "@/server/dal/notification-repository";
import { EmailNotificationChannel } from "@/server/providers/channels/email-notification-channel";
import { InAppNotificationChannel } from "@/server/providers/channels/in-app-notification-channel";
import { WebPushNotificationChannel } from "@/server/providers/channels/web-push-notification-channel";
import type {
  NotificationChannel,
  NotificationDispatchResult,
  NotificationPayload,
} from "@/server/providers/notification-channel";

export class NotificationService {
  private readonly repo: NotificationRepository;
  private readonly channels: NotificationChannel[];

  constructor(deps?: {
    repo?: NotificationRepository;
    channels?: NotificationChannel[];
  }) {
    this.repo = deps?.repo ?? notificationRepository;
    this.channels = deps?.channels ?? [
      new InAppNotificationChannel(this.repo),
      new WebPushNotificationChannel(this.repo),
      new EmailNotificationChannel(undefined, this.repo),
    ];
  }

  async dispatchAll(
    payload: NotificationPayload
  ): Promise<NotificationDispatchResult[]> {
    const deliver = async (
      channel: NotificationChannel,
      message: NotificationPayload
    ) => {
      try {
        return await channel.send(message);
      } catch {
        return {
          channel: channel.name,
          delivered: false,
          detail: "Delivery failed. Check the provider configuration or try again.",
        };
      }
    };
    const push = this.channels.find((channel) => channel.name === "web_push");
    const pushResult = push && deliver(push, payload);
    return Promise.all(
      this.channels.map(async (channel) => {
        if (channel === push && pushResult) return pushResult;
        if (channel.name === "email" && pushResult) {
          return deliver(channel, {
            ...payload,
            pushDelivered: (await pushResult).delivered,
          });
        }
        return deliver(channel, payload);
      })
    );
  }

  async sendTestReminder(
    userId: string,
    timezone: string
  ): Promise<NotificationDispatchResult[]> {
    return this.dispatchAll({
      userId,
      type: "reminder.test",
      title: "Test reminder from Folio",
      body: "Your multi-channel notification pipeline is active and ready.",
      entityType: "test",
      entityId: "test-reminder",
      deepLink: "/app/settings/notifications",
      remindAt: Date.now(),
      timezone,
    });
  }
}

export const notificationService = new NotificationService();
