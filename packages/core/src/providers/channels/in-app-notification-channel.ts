import {
  notificationRepository,
  type NotificationRepository,
} from "@repo/core/dal/notification-repository";
import type {
  NotificationChannel,
  NotificationDispatchResult,
  NotificationPayload,
} from "@repo/core/providers/notification-channel";

export class InAppNotificationChannel implements NotificationChannel {
  readonly name = "in_app";

  constructor(private readonly repo: NotificationRepository = notificationRepository) {}

  async send(
    payload: NotificationPayload
  ): Promise<NotificationDispatchResult> {
    const { notification, inserted } = await this.repo.createIdempotent({
      userId: payload.userId,
      type: payload.type,
      deepLink: payload.deepLink,
      deliveryKey: payload.deliveryKey,
      title: payload.title,
      body: payload.body,
      entityType: payload.entityType,
      entityId: payload.reminderId
        ? `${payload.entityId}::${payload.reminderId}`
        : payload.entityId,
    });

    if (!inserted || !notification) {
      return {
        channel: this.name,
        delivered: false,
        skipped: true,
        detail: "Duplicate notification suppressed.",
      };
    }

    return {
      channel: this.name,
      delivered: true,
      detail: notification.id,
    };
  }
}
