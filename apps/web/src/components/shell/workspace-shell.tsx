"use client";

import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import dynamic from "next/dynamic";
import { useQueryClient } from "@tanstack/react-query";
import { Menu, Plus, WifiOff } from "lucide-react";
import { Resizable, ResizableHandle, ResizablePanel } from "@ui-sdk/react/resizable";
import { PandaIcon } from "@/components/agent/panda-icon";
import { PageContextProvider } from "@/components/agent/page-context-provider";
import { WebMcpBridgeEffect } from "@/components/agent/webmcp-bridge-effect";
import { BrandLogo } from "@/components/brand-mark";
import { DetailSheetProvider } from "@/components/shell/detail-sheet-context";
import { LeftRail, type ShellUser } from "@/components/shell/left-rail";
import { NotificationBell } from "@/components/shell/notification-bell";
import { TimezoneSync } from "@/components/shell/timezone-sync";
import { WorkspaceChromeProvider } from "@/components/shell/workspace-chrome-context";
import { AgentConfirmHost } from "@/components/ui-agent/agent-confirm-host";
import { ThemeToggle } from "@/components/theme-toggle";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from "@/components/ui/sheet";
import { useWorkspaceBootstrapQuery } from "@/hooks/use-workspace-queries";
import { APP_NAME } from "@/lib/constants";
import { clearAllEphemeralRunSecrets } from "@/lib/ephemeral-run-secrets";
import { invalidateWorkspaceDomains } from "@/lib/query/query-keys";
import { cn } from "@/lib/utils";
import type { SidebarSummary } from "@repo/core/dal/workspace-repository";
import type { NotificationRecord } from "@repo/db/schema";
import { useWorkspaceUIStore } from "@/stores/workspace-ui-store";

const DetailSheet = dynamic(
  () =>
    import("@/components/shell/detail-sheet").then((mod) => mod.DetailSheet),
  { ssr: false }
);

const QuickCaptureDialog = dynamic(
  () =>
    import("@/components/capture/quick-capture-dialog").then(
      (mod) => mod.QuickCaptureDialog
    ),
  { ssr: false }
);

const AssistantDrawer = dynamic(
  () =>
    import("@/components/agent/assistant-drawer").then(
      (mod) => mod.AssistantDrawer
    ),
  { ssr: false }
);

const dockQuery = "(min-width: 1024px)";
const alongsideInspectorQuery = "(min-width: 1440px)";
const closedPandaLayout = [100, 0];

function subscribePanelViewport(onChange: () => void) {
  const queries = [window.matchMedia(dockQuery), window.matchMedia(alongsideInspectorQuery)];
  for (const query of queries) query.addEventListener("change", onChange);
  return () => { for (const query of queries) query.removeEventListener("change", onChange); };
}

function readPanelViewport() {
  return window.matchMedia(alongsideInspectorQuery).matches ? "wide"
    : window.matchMedia(dockQuery).matches ? "desktop" : "compact";
}

interface WorkspaceShellProps {
  user: ShellUser;
  summary: SidebarSummary;
  initialNotifications: NotificationRecord[];
  initialFetchedAtMs: number;
  initialRailCollapsed?: boolean;
  children: React.ReactNode;
}

/**
 * Three-Zone App Shell:
 * 1. Left Rail (220px collapsible desktop rail, persisted via Zustand + cookie for 0 CLS; Sheet drawer on mobile)
 * 2. Main Canvas (scrollable route content preserving scroll position + Skip link + Offline banner)
 * 3. Right Slide-Over Detail Sheet (440px lazy-loaded non-blocking interactive inspector)
 * + Lazy-loaded Global ⌘K Quick Capture dialog & Query-backed Notification Bell
 */
export function WorkspaceShell({
  user,
  summary,
  initialNotifications,
  initialFetchedAtMs,
  initialRailCollapsed = false,
  children,
}: WorkspaceShellProps) {
  const queryClient = useQueryClient();
  const railCollapsed = useWorkspaceUIStore((s) => s.railCollapsed);
  const toggleRailCollapsed = useWorkspaceUIStore((s) => s.toggleRailCollapsed);
  const mobileMenuOpen = useWorkspaceUIStore((s) => s.mobileMenuOpen);
  const setMobileMenuOpen = useWorkspaceUIStore((s) => s.setMobileMenuOpen);
  const quickCaptureOpen = useWorkspaceUIStore((s) => s.quickCaptureOpen);
  const setQuickCaptureOpen = useWorkspaceUIStore((s) => s.setQuickCaptureOpen);
  const assistantDrawerOpen = useWorkspaceUIStore((s) => s.assistantDrawerOpen);
  const setAssistantDrawerOpen = useWorkspaceUIStore(
    (s) => s.setAssistantDrawerOpen
  );
  const hasActiveDetail = useWorkspaceUIStore((s) => s.activeDetail !== null);
  const isOnline = useWorkspaceUIStore((s) => s.isOnline);
  const [quickCaptureMounted, setQuickCaptureMounted] = useState(false);
  const [assistantMounted, setAssistantMounted] = useState(false);
  const [railHydrated, setRailHydrated] = useState(false);
  const [pandaLayout, setPandaLayout] = useState([64, 36]);
  const panelViewport = useSyncExternalStore(subscribePanelViewport, readPanelViewport, () => "compact" as const);
  const showPanda = assistantDrawerOpen && (!hasActiveDetail || panelViewport === "wide");
  const dockPanda = showPanda && panelViewport !== "compact";

  useEffect(() => useWorkspaceUIStore.subscribe((state) => {
    if (state.assistantDrawerOpen) setAssistantMounted(true);
  }), []);

  // Align client Zustand rail state with SSR cookie without triggering 220px -> 52px CLS
  useEffect(() => {
    const syncHydrated = () => {
      const store = useWorkspaceUIStore.getState();
      if (store.railCollapsed !== initialRailCollapsed) {
        // Prefer persisted cookie when localStorage hasn't diverged, else keep user's choice
        document.cookie = `folio-rail-collapsed=${store.railCollapsed ? "1" : "0"}; Path=/; Max-Age=31536000; SameSite=Lax`;
      }
      setRailHydrated(true);
    };
    if (!useWorkspaceUIStore.persist?.hasHydrated()) {
      void Promise.resolve(useWorkspaceUIStore.persist?.rehydrate()).finally(
        syncHydrated
      );
    } else {
      syncHydrated();
    }
  }, [initialRailCollapsed]);

  const effectiveRailCollapsed = railHydrated
    ? railCollapsed
    : initialRailCollapsed;

  // Cross-tenant safety guard: if `user.id` transitions inside the same browser
  // SPA lifecycle (e.g. session expiry + soft re-login), immediately purge
  // ephemeral UI state, RAM secrets, and any cached queries belonging to another user.
  const activeUserIdRef = useRef<string>(user.id);
  const mobileMenuTriggerRef = useRef<HTMLButtonElement>(null);
  const mobileAssistantTriggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (activeUserIdRef.current !== user.id) {
      activeUserIdRef.current = user.id;
      clearAllEphemeralRunSecrets();
      useWorkspaceUIStore.getState().resetSessionState();
      queryClient.removeQueries({
        predicate: (query) =>
          Array.isArray(query.queryKey) &&
          query.queryKey[0] === "workspace" &&
          query.queryKey[1] !== user.id,
      });
    }
  }, [queryClient, user.id]);

  // Listen for Service Worker notification quick-actions (`snooze_15m`, `mark_done`)
  // and immediately refresh affected workspace views.
  useEffect(() => {
    if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") {
      return;
    }
    const channel = new BroadcastChannel("folio-sw-sync");
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type === "notification_received") {
        void invalidateWorkspaceDomains(queryClient, user.id, ["notifications"]);
        return;
      }
      void invalidateWorkspaceDomains(queryClient, user.id, [
        "tasks",
        "reminders",
        "notifications",
        "projects",
        "sidebar",
      ]);
    };
    channel.addEventListener("message", onMessage);
    return () => {
      channel.removeEventListener("message", onMessage);
      channel.close();
    };
  }, [queryClient, user.id]);

  const bootstrapQuery = useWorkspaceBootstrapQuery(
    user.id,
    {
      summary,
      notifications: initialNotifications,
      timezone: user.timezone,
      userName: user.name,
      isAdmin: user.isAdmin,
    },
    initialFetchedAtMs
  );

  const liveSummary = bootstrapQuery.data.summary;
  const liveNotifications = bootstrapQuery.data.notifications;
  const liveTimezone = bootstrapQuery.data.timezone || user.timezone;
  const liveUserName = bootstrapQuery.data.userName || user.name;
  const liveIsAdmin = bootstrapQuery.data.isAdmin ?? user.isAdmin ?? false;

  const openQuickCapture = useCallback(() => {
    setQuickCaptureMounted(true);
    setQuickCaptureOpen(true);
  }, [setQuickCaptureOpen]);

  const handleQuickCaptureOpenChange = useCallback(
    (open: boolean) => {
      if (open) setQuickCaptureMounted(true);
      setQuickCaptureOpen(open);
    },
    [setQuickCaptureOpen]
  );

  // Global ⌘K (Quick Capture) & ⌘J (Panda) shortcuts
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setQuickCaptureMounted(true);
        useWorkspaceUIStore.getState().toggleQuickCapture();
      } else if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === "j"
      ) {
        event.preventDefault();
        setAssistantMounted(true);
        useWorkspaceUIStore.getState().toggleAssistantDrawer();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const actionsValue = useMemo(
    () => ({
      userId: user.id,
      openQuickCapture,
    }),
    [user.id, openQuickCapture]
  );

  const dataValue = useMemo(
    () => ({
      unreadCount: liveSummary.unreadNotificationsCount,
      notifications: liveNotifications,
      projects: liveSummary.projects,
      timezone: liveTimezone,
    }),
    [
      liveNotifications,
      liveSummary.projects,
      liveSummary.unreadNotificationsCount,
      liveTimezone,
    ]
  );

  return (
    <WorkspaceChromeProvider actionsValue={actionsValue} dataValue={dataValue}>
      <PageContextProvider timezone={liveTimezone}>
        <DetailSheetProvider>
          <TimezoneSync currentTimezone={liveTimezone} />
          <WebMcpBridgeEffect />
        {quickCaptureMounted || quickCaptureOpen ? (
          <QuickCaptureDialog
            open={quickCaptureOpen}
            onOpenChange={handleQuickCaptureOpenChange}
            timezone={liveTimezone}
          />
        ) : null}

        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:border focus:border-border focus:bg-card focus:px-3 focus:py-2 focus:text-xs focus:font-medium focus:text-foreground focus:outline-none"
        >
          Skip to main content
        </a>

        <div
          data-workspace-shell=""
          className="flex h-dvh max-h-dvh w-full flex-col overflow-hidden overscroll-none bg-background text-foreground md:flex-row"
        >
          {/* Mobile header with Sheet drawer trigger, Quick Capture & Bell */}
          <header className="flex h-[calc(2.75rem+env(safe-area-inset-top))] shrink-0 items-center justify-between border-b border-border bg-sidebar px-2.5 pt-[env(safe-area-inset-top)] md:hidden">
            <div className="flex items-center gap-2">
              <Button
                ref={mobileMenuTriggerRef}
                type="button"
                variant="ghost"
                size="icon"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Open navigation menu"
                className="mira-icon-btn text-muted-foreground hover:text-foreground"
              >
                <Menu className="size-4" />
              </Button>
              <span className="inline-flex items-center">
                <BrandLogo height={19} priority />
              </span>
            </div>
            <div className="flex items-center gap-1">
              <Button
                ref={mobileAssistantTriggerRef}
                type="button"
                variant={assistantDrawerOpen ? "secondary" : "ghost"}
                size="icon"
                onClick={() => {
                  setAssistantMounted(true);
                  useWorkspaceUIStore.getState().toggleAssistantDrawer();
                }}
                aria-label="Toggle Panda"
                className="mira-icon-btn text-foreground"
              >
                <PandaIcon size={21} />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={openQuickCapture}
                aria-label="Quick capture"
                className="mira-icon-btn text-muted-foreground hover:text-foreground"
              >
                <Plus className="size-4" />
              </Button>
              <NotificationBell
                initialNotifications={liveNotifications}
                totalUnread={liveSummary.unreadNotificationsCount}
                timezone={liveTimezone}
              />
              <ThemeToggle compact />
            </div>
          </header>

          {/* Mobile Left Rail Sheet */}
          <Sheet open={mobileMenuOpen} onOpenChange={setMobileMenuOpen}>
            <SheetContent
              side="left"
              className="w-[240px] border-r border-sidebar-border bg-sidebar p-0"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                const { assistantDrawerOpen, quickCaptureOpen } = useWorkspaceUIStore.getState();
                if (assistantDrawerOpen || quickCaptureOpen) return;
                mobileMenuTriggerRef.current?.focus({ preventScroll: true });
              }}
            >
              <SheetTitle className="sr-only">{APP_NAME} navigation</SheetTitle>
              <SheetDescription className="sr-only">
                Workspace smart views, projects, and account controls.
              </SheetDescription>
              <Suspense fallback={null}>
                <LeftRail
                  user={{
                    ...user,
                    name: liveUserName,
                    timezone: liveTimezone,
                    isAdmin: liveIsAdmin,
                  }}
                  summary={liveSummary}
                  onNavigate={() => setMobileMenuOpen(false)}
                />
              </Suspense>
            </SheetContent>
          </Sheet>

          {/* Zone 1: Desktop Left Rail (220px expanded / 52px collapsed) */}
          <aside
            aria-label="Primary sidebar"
            className={cn(
              "hidden h-full shrink-0 border-r border-sidebar-border transition-[width] duration-150 md:block",
              effectiveRailCollapsed ? "w-[52px]" : "w-[220px]"
            )}
          >
            <Suspense fallback={null}>
              <LeftRail
                user={{
                  ...user,
                  name: liveUserName,
                  timezone: liveTimezone,
                  isAdmin: liveIsAdmin,
                }}
                summary={liveSummary}
                collapsed={effectiveRailCollapsed}
                onToggleCollapse={toggleRailCollapsed}
              />
            </Suspense>
          </aside>

          <Resizable
            className="flex h-full max-h-full min-h-0 min-w-0 flex-1 overflow-hidden"
            layout={dockPanda ? pandaLayout : closedPandaLayout}
            disabled={!dockPanda}
            onLayoutChange={(layout, details) => {
              if (details.source === "agent") details.cancel();
              else if (dockPanda && (details.reason === "drag" || details.reason === "step-key")) setPandaLayout(layout);
            }}
          >
            <ResizablePanel id="workspace-content-panel" defaultSize={100}
              minSize={dockPanda && hasActiveDetail ? "600px" : dockPanda ? "360px" : 0}
              className="flex h-full max-h-full min-h-0 min-w-0 overflow-hidden"
            >
              <main
                id="main-content"
                tabIndex={-1}
                className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto overscroll-contain bg-background outline-none max-md:pb-[env(safe-area-inset-bottom)]"
              >
                {!isOnline ? (
                  <div
                    role="status"
                    aria-live="polite"
                    className="flex shrink-0 items-center justify-center gap-2 border-b border-reminder/35 bg-reminder/10 px-4 py-1.5 text-xs text-foreground"
                  >
                    <WifiOff className="size-3.5 shrink-0 text-reminder" />
                    <span>
                      You&rsquo;re offline. Cached views remain readable; changes
                      will save once connection returns.
                    </span>
                  </div>
                ) : null}
                {children}
              </main>

              {hasActiveDetail ? <DetailSheet timezone={liveTimezone} compact={dockPanda} /> : null}
            </ResizablePanel>
            <ResizableHandle aria-label="Resize Panda panel" data-agent-hidden
              className={cn("h-full w-px shrink-0 bg-border outline-none focus-visible:bg-ring focus-visible:ring-2 focus-visible:ring-ring data-dragging:bg-ring data-hovering:bg-ring", !dockPanda && "hidden")}
            />
            <ResizablePanel id="panda-content-panel" defaultSize={0} minSize={dockPanda ? "320px" : 0}
              maxSize={dockPanda ? "560px" : 0} className="flex h-full max-h-full min-h-0 min-w-0 flex-col overflow-hidden"
            >
              {assistantMounted || assistantDrawerOpen ? (
                <AssistantDrawer
                  key={user.id}
                  open={showPanda}
                  docked={dockPanda}
                  onClose={() => setAssistantDrawerOpen(false)}
                  onMobileCloseAutoFocus={() => mobileAssistantTriggerRef.current?.focus({ preventScroll: true })}
                  userId={user.id}
                  timezone={liveTimezone}
                />
              ) : null}
            </ResizablePanel>
          </Resizable>
          <AgentConfirmHost />
        </div>
        </DetailSheetProvider>
      </PageContextProvider>
    </WorkspaceChromeProvider>
  );
}
