"use client";

import { useOptimistic, useState, useSyncExternalStore, useTransition } from "react";
import Link from "next/link";
import { formatInTimeZone } from "date-fns-tz";
import { Bell, CheckCheck, Clock, ExternalLink, X } from "lucide-react";
import { toast } from "sonner";
import {
  markAllNotificationsReadAction,
  markNotificationReadAction,
} from "@/actions/notifications";
import { snoozeReminderAction } from "@/actions/reminders";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { useInvalidateWorkspace } from "@/hooks/use-workspace-queries";
import type { SnoozePreset } from "@/lib/reminder-presets";
import { sanitizeCallbackUrl } from "@/lib/redirect";
import { cn } from "@/lib/utils";
import type { NotificationRecord } from "@repo/db/schema";

const MOBILE_NOTIF_QUERY = "(max-width: 767px)";
const subscribeMobileNotif = (listener: () => void) => {
  const media = window.matchMedia(MOBILE_NOTIF_QUERY);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
};
const readMobileNotif = () => window.matchMedia(MOBILE_NOTIF_QUERY).matches;
const readServerMobileNotif = () => false;

interface NotificationBellProps {
  initialNotifications: NotificationRecord[];
  totalUnread: number;
  timezone: string;
}

function parseEntityAndReminderId(rawEntityId: string | null): {
  entityId: string | null;
  reminderId: string | null;
} {
  if (!rawEntityId) return { entityId: null, reminderId: null };
  const parts = rawEntityId.split("::");
  return {
    entityId: parts[0] ?? null,
    reminderId: parts[1] ?? null,
  };
}

function getDeepLink(notif: NotificationRecord): string {
  if (notif.deepLink) return sanitizeCallbackUrl(notif.deepLink, "/app/reminders");
  if (notif.entityType === "operation_invitation") return "/app/operations?tab=shared";
  if (notif.entityType === "operation") return "/app/operations";
  const { entityId } = parseEntityAndReminderId(notif.entityId);
  if (notif.type === "reminder.test") {
    return "/app/settings/notifications";
  }
  if (
    notif.entityType === "habit_monitor_request" ||
    notif.type === "habit.monitor_requested" ||
    notif.entityType === "habit_review" ||
    notif.type === "habit.review_open" ||
    notif.entityType === "habit_comment" ||
    notif.type === "habit.comment_posted"
  ) {
    return "/app/habits/circle";
  }
  if (
    notif.entityType === "habit" ||
    notif.entityType === "habit_nudge" ||
    notif.type === "habit.nudge"
  ) {
    return "/app/habits";
  }
  if (notif.entityType === "note" && entityId) {
    return `/app/notes?item=${encodeURIComponent(entityId)}`;
  }
  if (notif.entityType === "task" && entityId) {
    return `/app/inbox?item=${encodeURIComponent(entityId)}`;
  }
  return "/app/reminders";
}

function formatCreatedAt(ms: number, timezone: string): string {
  try {
    return formatInTimeZone(ms, timezone, "MMM d · HH:mm");
  } catch {
    return formatInTimeZone(ms, "UTC", "MMM d · HH:mm");
  }
}

export function NotificationBell({
  initialNotifications,
  totalUnread,
  timezone,
}: NotificationBellProps) {
  const [open, setOpen] = useState(false);
  const mobile = useSyncExternalStore(
    subscribeMobileNotif,
    readMobileNotif,
    readServerMobileNotif
  );
  const invalidate = useInvalidateWorkspace();
  const [isPending, startTransition] = useTransition();

  const [{ items: optimisticItems, unreadCount }, applyOptimistic] = useOptimistic<
    { items: NotificationRecord[]; unreadCount: number },
    { type: "mark_one"; id: string } | { type: "mark_all" }
  >({ items: initialNotifications, unreadCount: totalUnread }, (state, action) => {
    if (action.type === "mark_all")
      return {
        items: state.items.map((item) => ({ ...item, isRead: true })),
        unreadCount: 0,
      };
    const wasUnread = state.items.some((item) => item.id === action.id && !item.isRead);
    return {
      items: state.items.map((item) =>
        item.id === action.id ? { ...item, isRead: true } : item
      ),
      unreadCount: Math.max(0, state.unreadCount - Number(wasUnread)),
    };
  });

  const handleMarkAllRead = () => {
    if (unreadCount === 0) return;
    startTransition(async () => {
      applyOptimistic({ type: "mark_all" });
      const result = await markAllNotificationsReadAction();
      if (!result.ok) {
        toast.error(result.error.message);
        return;
      }
      await invalidate(["notifications"]);
    });
  };

  const handleMarkOneRead = (id: string) => {
    startTransition(async () => {
      applyOptimistic({ type: "mark_one", id });
      const result = await markNotificationReadAction({ notificationId: id });
      if (!result.ok) {
        toast.error(result.error.message);
        return;
      }
      await invalidate(["notifications"]);
    });
  };

  const handleSnooze = (
    notificationId: string,
    reminderId: string,
    preset: SnoozePreset
  ) => {
    startTransition(async () => {
      applyOptimistic({ type: "mark_one", id: notificationId });
      const snoozeRes = await snoozeReminderAction({ reminderId, preset });

      if (!snoozeRes.ok) {
        toast.error(snoozeRes.error.message);
        return;
      }

      const marked = await markNotificationReadAction({ notificationId });
      if (!marked.ok) toast.error(marked.error.message);
      await invalidate(["notifications", "reminders", "tasks", "notes", "sidebar"]);
      toast.success(
        `Snoozed until ${formatCreatedAt(snoozeRes.data.remindAt, timezone)}`
      );
    });
  };

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) void invalidate(["notifications"]);
  };

  const triggerButton = (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      onClick={mobile ? () => handleOpenChange(!open) : undefined}
      aria-label={
        unreadCount > 0
          ? `Notifications (${unreadCount} unread)`
          : "Notifications"
      }
      className="mira-icon-btn relative text-muted-foreground hover:text-foreground"
    >
      <Bell className="size-3.5" />
      {unreadCount > 0 ? (
        <span className="mono-tabular absolute top-0.5 right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-reminder px-1 text-[9px] font-semibold text-primary-foreground">
          {unreadCount > 9 ? "9+" : unreadCount}
        </span>
      ) : null}
    </Button>
  );

  const panelContent = (
    <div className={cn("flex min-h-0 flex-col", mobile && "h-full")}>
      <div
        className={cn(
          "flex shrink-0 items-center justify-between gap-2 px-3 py-2.5",
          mobile && "bg-card px-4 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-3"
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <span className={cn("font-semibold text-foreground", mobile ? "text-sm" : "text-xs")}>
            Notifications
          </span>
          {unreadCount > 0 ? (
            <span className="mono-tabular shrink-0 rounded bg-reminder/15 px-1.5 py-0.5 text-[10px] font-medium text-reminder">
              {unreadCount} unread
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={unreadCount === 0 || isPending}
            onClick={handleMarkAllRead}
            className={cn(
              "gap-1 px-1.5 text-[11px] text-muted-foreground hover:text-foreground",
              mobile ? "h-8" : "h-6"
            )}
          >
            <CheckCheck className="size-3" />
            Mark all read
          </Button>
          {mobile ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Close notifications"
              onClick={() => setOpen(false)}
              className="mira-icon-btn text-muted-foreground hover:text-foreground"
            >
              <X className="size-4" />
            </Button>
          ) : null}
        </div>
      </div>

      <Separator />

      <div
        className={cn(
          "folio-scroll overflow-y-auto overscroll-contain",
          mobile ? "min-h-0 flex-1 px-3 py-3" : "max-h-80"
        )}
      >
        {optimisticItems.length === 0 ? (
          <div className="px-4 py-10 text-center text-xs text-muted-foreground">
            No notifications yet. Triggered reminders will appear here.
          </div>
        ) : (
          <ol
            aria-label="Recent notifications timeline"
            className={cn("relative", mobile ? "space-y-1" : "p-2")}
          >
            {optimisticItems.map((item, idx) => {
              const isLast = idx === optimisticItems.length - 1;
              const { reminderId } = parseEntityAndReminderId(item.entityId);
              const deepLink = getDeepLink(item);

              return (
                <li
                  key={item.id}
                  className={cn(
                    "relative flex items-start gap-2.5 pl-1",
                    !isLast && "pb-2"
                  )}
                >
                  {!isLast ? (
                    <span
                      aria-hidden="true"
                      className="absolute top-4 bottom-0 left-[9px] w-px bg-border"
                    />
                  ) : null}
                  <span
                    aria-hidden="true"
                    className={cn(
                      "relative z-10 mt-2 size-2.5 shrink-0 rounded-full border",
                      !item.isRead
                        ? "border-reminder bg-reminder"
                        : "border-border bg-card"
                    )}
                  />
                  <div
                    className={cn(
                      "min-w-0 flex-1 space-y-1.5 rounded-md border px-2.5 py-2 text-xs transition-colors",
                      !item.isRead
                        ? "border-reminder/30 bg-accent/50"
                        : "border-border/70 bg-background/50"
                    )}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-medium text-foreground">
                          {item.title}
                        </p>
                        <p className="mt-0.5 line-clamp-2 text-[11px] text-muted-foreground [overflow-wrap:anywhere]">
                          {item.body}
                        </p>
                      </div>
                      <span className="mono-tabular shrink-0 text-[10px] text-muted-foreground">
                        {formatCreatedAt(item.createdAt, timezone)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                      <div className="flex flex-wrap items-center gap-1">
                        {reminderId ? (
                          <>
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              disabled={isPending}
                              onClick={() =>
                                handleSnooze(item.id, reminderId, "15m")
                              }
                              className={cn(
                                "mono-tabular px-1.5 text-[10px]",
                                mobile ? "h-7" : "h-5"
                              )}
                            >
                              <Clock className="mr-0.5 size-2.5 text-reminder" />
                              +15m
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              disabled={isPending}
                              onClick={() =>
                                handleSnooze(item.id, reminderId, "1h")
                              }
                              className={cn(
                                "mono-tabular px-1.5 text-[10px]",
                                mobile ? "h-7" : "h-5"
                              )}
                            >
                              +1h
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              disabled={isPending}
                              onClick={() =>
                                handleSnooze(item.id, reminderId, "tomorrow_9am")
                              }
                              className={cn("px-1.5 text-[10px]", mobile ? "h-7" : "h-5")}
                            >
                              Tom 9 AM
                            </Button>
                          </>
                        ) : null}
                      </div>

                      <div className="flex items-center gap-2">
                        {!item.isRead ? (
                          <button
                            type="button"
                            onClick={() => handleMarkOneRead(item.id)}
                            className={cn(
                              "text-[10px] text-muted-foreground hover:text-foreground",
                              mobile && "py-1 text-[11px]"
                            )}
                          >
                            Mark read
                          </button>
                        ) : null}
                        <Link
                          href={deepLink}
                          onClick={() => {
                            if (!item.isRead) handleMarkOneRead(item.id);
                            setOpen(false);
                          }}
                          className={cn(
                            "inline-flex items-center gap-0.5 font-medium text-foreground underline-offset-2 hover:underline",
                            mobile ? "py-1 text-[11px]" : "text-[10px]"
                          )}
                        >
                          Open
                          <ExternalLink className="size-2.5" />
                        </Link>
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </div>

      <Separator />
      <div
        className={cn(
          "flex shrink-0 items-center justify-between px-3 py-1.5 text-[11px] text-muted-foreground",
          mobile && "bg-card px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] text-xs"
        )}
      >
        <Link
          href="/app/reminders"
          onClick={() => setOpen(false)}
          className="hover:text-foreground"
        >
          All reminders
        </Link>
        <Link
          href="/app/settings/notifications"
          onClick={() => setOpen(false)}
          className="hover:text-foreground"
        >
          Push settings
        </Link>
      </div>
    </div>
  );

  if (mobile) {
    return (
      <>
        {triggerButton}
        <Sheet open={open} onOpenChange={handleOpenChange}>
          <SheetContent
            side="right"
            showCloseButton={false}
            data-testid="mobile-notifications-sheet"
            className="h-dvh w-screen max-w-none border-0 bg-background p-0"
          >
            <SheetTitle className="sr-only">Notifications</SheetTitle>
            <SheetDescription className="sr-only">
              Recent reminders and workspace activity notifications.
            </SheetDescription>
            {panelContent}
          </SheetContent>
        </Sheet>
      </>
    );
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>

      <PopoverContent
        align="end"
        aria-label="Notifications"
        className="w-[340px] max-w-[calc(100vw-1rem)] border-border bg-popover p-0"
      >
        {panelContent}
      </PopoverContent>
    </Popover>
  );
}
