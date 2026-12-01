import type { Metadata } from "next";
import { NotificationsSettingsPanel } from "@/components/workspace/notifications-settings-panel";
import { SettingsSubnav } from "@/components/workspace/settings-subnav";
import { ViewHeader } from "@/components/workspace/view-header";
import { requireWorkspacePageSession } from "@/server/dal/page-session";
import { notificationRepository } from "@repo/core/dal/notification-repository";
import { webPushTransport } from "@repo/core/providers/channels/web-push-notification-channel";

export const metadata: Metadata = {
  title: "Notification Settings",
};

export default async function NotificationsSettingsPage() {
  const { user } = await requireWorkspacePageSession();
  const subscriptions =
    await notificationRepository.listPushSubscriptionsForUser(user.id);

  const vapidStatus = webPushTransport.configuration();
  return (
    <div className="flex flex-1 flex-col">
      <ViewHeader
        title="Settings"
        subtitle="Web Push subscriptions and reminder delivery"
        meta={`${subscriptions.length} ${subscriptions.length === 1 ? "device" : "devices"}`}
      />
      <div className="mx-auto w-full max-w-2xl p-4 md:p-6">
        <SettingsSubnav />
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
        />
      </div>
    </div>
  );
}
