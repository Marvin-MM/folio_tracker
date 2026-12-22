"use client";

import { useEffect } from "react";
import { syncPushSubscriptionAction } from "@/actions/notifications";
import { keepPushSubscriptionAlive } from "@/lib/push-subscription";

/** Keeps reminders arriving on this device after the browser replaces its push subscription. */
export function PushSubscriptionKeeper({ userId }: { readonly userId: string }) {
  useEffect(() => {
    // Not urgent: let the workspace settle first.
    const timer = window.setTimeout(() => {
      void keepPushSubscriptionAlive({
        userId,
        vapidPublicKey: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim(),
        sync: async (input) => {
          const result = await syncPushSubscriptionAction(input);
          return result.ok ? result.data.status : null;
        },
      }).catch(() => undefined);
    }, 4_000);
    return () => window.clearTimeout(timer);
  }, [userId]);
  return null;
}
