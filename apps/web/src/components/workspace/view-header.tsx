"use client";

import Link from "next/link";
import { Plus } from "lucide-react";
import { PandaIcon } from "@/components/agent/panda-icon";
import { NotificationBell } from "@/components/shell/notification-bell";
import { useWorkspaceChrome } from "@/components/shell/workspace-chrome-context";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { useWorkspaceUIStore } from "@/stores/workspace-ui-store";

interface ViewHeaderProps {
  title: string;
  subtitle?: string;
  meta?: string;
  metaHref?: string;
  actions?: React.ReactNode;
  sticky?: boolean;
}

export function ViewHeader({
  title,
  subtitle,
  meta,
  metaHref,
  actions,
  sticky = true,
}: ViewHeaderProps) {
  const { openQuickCapture, notifications, unreadCount, timezone } = useWorkspaceChrome();
  const assistantDrawerOpen = useWorkspaceUIStore((s) => s.assistantDrawerOpen);
  const toggleAssistantDrawer = useWorkspaceUIStore(
    (s) => s.toggleAssistantDrawer
  );

  return (
    <div className={cn("flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border bg-background px-4 md:px-6",
      sticky && "sticky top-0 z-30")}>
      <div className="flex min-w-0 flex-1 items-baseline gap-2.5">
        <h1 className="max-w-[16rem] shrink-0 truncate text-sm font-semibold tracking-tight text-foreground">
          {title}
        </h1>
        {subtitle ? (
          <span className="hidden min-w-0 flex-1 truncate text-xs text-muted-foreground xl:inline">
            {subtitle}
          </span>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {metaHref ? (
          <Link
            href={metaHref}
            aria-label={`Open day page: ${meta ?? ""}`}
            className="mono-tabular hidden text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline sm:inline"
          >
            {meta}
          </Link>
        ) : meta ? (
          <span className="mono-tabular hidden text-[11px] text-muted-foreground sm:inline">
            {meta}
          </span>
        ) : null}
        {actions}
        <Button
          type="button"
          variant={assistantDrawerOpen ? "default" : "outline"}
          size="sm"
          onClick={toggleAssistantDrawer}
          aria-label="Toggle Panda"
          aria-pressed={assistantDrawerOpen}
          className="hidden h-7 gap-1 border-border px-2 text-xs font-normal md:inline-flex"
        >
          <PandaIcon size={17} />
          <span>Panda</span>
          <kbd
            className={
              assistantDrawerOpen
                ? "mono-tabular ml-0.5 text-[10px] opacity-80"
                : "mono-tabular ml-0.5 text-[10px] text-muted-foreground"
            }
          >
            ⌘J
          </kbd>
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={openQuickCapture}
          aria-label="Open quick capture"
          className="hidden h-7 gap-1 border-border bg-card px-2 text-xs font-normal text-foreground hover:bg-accent md:inline-flex"
        >
          <Plus className="size-3" />
          <span>Capture</span>
          <kbd className="mono-tabular ml-0.5 text-[10px] text-muted-foreground">
            ⌘K
          </kbd>
        </Button>
        <div className="hidden md:block">
          <NotificationBell
            initialNotifications={notifications}
            totalUnread={unreadCount}
            timezone={timezone}
          />
        </div>
      </div>
    </div>
  );
}

export function WorkspaceViewSkeleton() {
  return (
    <div className="flex flex-1 flex-col">
      <div className="flex h-11 items-center justify-between border-b border-border px-4 md:px-6">
        <Skeleton className="h-4 w-28" />
        <Skeleton className="h-3.5 w-20" />
      </div>
      <div className="mx-auto w-full max-w-3xl space-y-2 p-4 md:p-6">
        {Array.from({ length: 6 }).map((_, index) => (
          <div
            key={index}
            className="mira-row flex items-center justify-between rounded-md border border-border bg-card px-3"
          >
            <div className="flex items-center gap-2.5">
              <Skeleton className="size-3.5 rounded-sm" />
              <Skeleton className="h-3.5 w-48 sm:w-64" />
            </div>
            <Skeleton className="h-3 w-16" />
          </div>
        ))}
      </div>
    </div>
  );
}
