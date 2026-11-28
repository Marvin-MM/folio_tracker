export interface NotificationPayload {
  userId: string;
  type: string;
  title: string;
  body: string;
  entityType:
    | "task"
    | "note"
    | "habit"
    | "habit_nudge"
    | "habit_monitor_request"
    | "habit_review"
    | "habit_comment"
    | "operation"
    | "operation_invitation"
    | "project_invitation"
    | "test";
  entityId: string;
  deliveryKey?: string;
  pushDelivered?: boolean;
  reminderId?: string;
  deepLink: string;
  remindAt?: number;
  timezone?: string;
}

export interface NotificationDispatchResult {
  channel: string;
  delivered: boolean;
  skipped?: boolean;
  removedDeviceIds?: string[];
  detail?: string;
}

export interface NotificationChannel {
  readonly name: string;
  send(payload: NotificationPayload, pushOutcome?: Promise<boolean>): Promise<NotificationDispatchResult>;
}
