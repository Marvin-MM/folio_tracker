import type { Metadata } from "next";
import { NotificationsSettingsPanel } from "@/components/workspace/notifications-settings-panel";
import { SettingsPageHeader } from "@/components/workspace/settings-subnav";
import { requireWorkspacePageSession } from "@/server/dal/page-session";
import { notificationRepository } from "@repo/core/dal/notification-repository";
import { systemNudgeService } from "@repo/core/services/system-nudge-service";
import { webPushTransport } from "@repo/core/providers/channels/web-push-notification-channel";

export const metadata: Metadata = {
  title: "Notification Settings",
};

export default async function NotificationsSettingsPage() {
  const { user } = await requireWorkspacePageSession();
  const [
    subscriptions,
    initialNudgePreferences,
    initialNudgePreview,
    initialNudgeStatus,
  ] = await Promise.all([
    notificationRepository.listPushSubscriptionsForUser(user.id),
    systemNudgeService.ensurePreferences(user.id),
    systemNudgeService.previewNudgeForUser(user.id),
    systemNudgeService.getUserDeliveryStatus(user.id),
  ]);

  const vapidStatus = webPushTransport.configuration();
  return (
    <div className="flex flex-1 flex-col">
      <SettingsPageHeader
        subtitle="Web Push subscriptions, daily smart nudges, and reminder delivery"
        meta={`${subscriptions.length} ${subscriptions.length === 1 ? "device" : "devices"}`}
      />
      <div className="mx-auto w-full max-w-2xl p-4 md:p-6">
        <NotificationsSettingsPanel
          vapidStatus={vapidStatus}
          vapidPublicKey={
            vapidStatus === "ready"
              ? process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim() || null
              : null
          }
          initialSubscriptions={subscriptions.map(
            ({ id, endpoint, userAgent, createdAt }) => ({
              id,
              endpoint,
              userAgent,
              createdAt,
            })
          )}
          emailRemindersEnabled={user.emailRemindersEnabled ?? true}
          timezone={user.timezone || "UTC"}
          initialNudgePreferences={initialNudgePreferences}
          initialNudgePreview={initialNudgePreview}
          initialNudgeStatus={initialNudgeStatus}
        />
      </div>
    </div>
  );
}
