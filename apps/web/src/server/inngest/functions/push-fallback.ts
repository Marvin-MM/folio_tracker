import { StepError } from "inngest";
import type { NotificationDispatchResult } from "@repo/core/providers/notification-channel";

/** Inngest only raises StepError after exhausting the step's retries. */
export function exhaustedPushResult(error: unknown): NotificationDispatchResult {
  if (!(error instanceof StepError)) throw error;
  return { channel: "web_push", delivered: false, detail: "Push retries exhausted." };
}
