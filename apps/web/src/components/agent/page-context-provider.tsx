"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import type { PageContext, PageViewKind } from "@repo/contracts";

export interface PageLiveMetadata {
  readonly activeEntityId?: string | null;
  readonly activeProjectId?: string | null;
  readonly selectedTab?: string | null;
  readonly dateKey?: string | null;
  readonly yearMonth?: string | null;
  readonly habitsMonthEmpty?: boolean;
  readonly previousMonthLabel?: string | null;
  readonly previousMonthYearMonth?: string | null;
  readonly previousMonthHabitCount?: number;
  readonly overdueTasksCount?: number;
  readonly unloggedHabitsTodayCount?: number;
  readonly isOperationBuilder?: boolean;
  readonly operationTitle?: string | null;
  readonly onQuickImportPreviousMonth?: (() => void) | null;
}

type RegisterPageMetadataFn = (patch: PageLiveMetadata) => () => void;

interface PageContextStoreValue {
  readonly pageContext: PageContext;
  readonly metadata: PageLiveMetadata;
  readonly registerPageMetadata: RegisterPageMetadataFn;
}

const PageContextReact = createContext<PageContextStoreValue | null>(null);
const PageMetadataRegisterReact = createContext<RegisterPageMetadataFn | null>(
  null
);

export function inferPageContextFromPathname(
  pathname: string,
  timezone: string
): PageContext {
  const cleanPath = pathname || "/app/inbox";

  let viewKind: PageViewKind = "other";
  let activeEntityId: string | null = null;
  let activeProjectId: string | null = null;
  let dateKey: string | null = null;

  if (cleanPath === "/app" || cleanPath.startsWith("/app/inbox")) {
    viewKind = "inbox";
  } else if (cleanPath.startsWith("/app/today")) {
    viewKind = "today";
  } else if (cleanPath.startsWith("/app/upcoming")) {
    viewKind = "upcoming";
  } else if (cleanPath.startsWith("/app/reminders")) {
    viewKind = "reminders";
  } else if (cleanPath.startsWith("/app/notes")) {
    viewKind = "notes";
  } else if (cleanPath.startsWith("/app/habits/circle")) {
    viewKind = "habit_circle";
  } else if (cleanPath.startsWith("/app/habits")) {
    viewKind = "habits";
  } else if (cleanPath.startsWith("/app/day/")) {
    viewKind = "day_ledger";
    const match = /^\/app\/day\/(\d{4}-\d{2}-\d{2})/.exec(cleanPath);
    if (match?.[1]) dateKey = match[1];
  } else if (cleanPath.startsWith("/app/projects/")) {
    viewKind = "project";
    const match = /^\/app\/projects\/([^/]+)/.exec(cleanPath);
    if (match?.[1]) activeProjectId = match[1];
  } else if (
    cleanPath === "/app/operations/new" ||
    /^\/app\/operations\/[^/]+\/edit/.test(cleanPath)
  ) {
    viewKind = "operation_edit";
    const match = /^\/app\/operations\/([^/]+)\/edit/.exec(cleanPath);
    if (match?.[1]) activeEntityId = match[1];
  } else if (/^\/app\/operations\/runs\//.test(cleanPath)) {
    viewKind = "operation_run";
    const match = /^\/app\/operations\/runs\/([^/]+)/.exec(cleanPath);
    if (match?.[1]) activeEntityId = match[1];
  } else if (/^\/app\/operations\/[^/]+/.test(cleanPath)) {
    viewKind = "operation_detail";
    const match = /^\/app\/operations\/([^/]+)/.exec(cleanPath);
    if (match?.[1]) activeEntityId = match[1];
  } else if (cleanPath.startsWith("/app/operations")) {
    viewKind = "operations";
  } else if (
    cleanPath.startsWith("/app/explore") ||
    cleanPath.startsWith("/explore")
  ) {
    viewKind = "explore";
  } else if (cleanPath.startsWith("/app/settings")) {
    viewKind = "settings";
  } else if (cleanPath.startsWith("/app/admin")) {
    viewKind = "admin";
  }

  return {
    route: cleanPath,
    viewKind,
    activeEntityId,
    activeProjectId,
    dateKey,
    timezone,
  };
}

export function PageContextProvider({
  timezone,
  children,
}: {
  timezone: string;
  children: ReactNode;
}) {
  const pathname = usePathname() ?? "/app/inbox";
  const [metadataState, setMetadataState] = useState<{
    pathname: string;
    data: PageLiveMetadata;
  }>({ pathname, data: {} });

  const effectiveMetadata = useMemo(
    () => (metadataState.pathname === pathname ? metadataState.data : {}),
    [metadataState, pathname]
  );

  const registerPageMetadata = useCallback<RegisterPageMetadataFn>(
    (patch: PageLiveMetadata) => {
      setMetadataState({
        pathname,
        data: patch,
      });
      return () => {
        setMetadataState((prev) =>
          prev.pathname === pathname ? { pathname, data: {} } : prev
        );
      };
    },
    [pathname]
  );

  const value = useMemo<PageContextStoreValue>(() => {
    const base = inferPageContextFromPathname(pathname, timezone);
    const pageContext: PageContext = {
      ...base,
      activeEntityId: effectiveMetadata.activeEntityId ?? base.activeEntityId,
      activeProjectId:
        effectiveMetadata.activeProjectId ?? base.activeProjectId,
      selectedTab: effectiveMetadata.selectedTab ?? base.selectedTab ?? null,
      dateKey: effectiveMetadata.dateKey ?? base.dateKey,
      timezone,
    };
    return {
      pageContext,
      metadata: effectiveMetadata,
      registerPageMetadata,
    };
  }, [effectiveMetadata, pathname, registerPageMetadata, timezone]);

  return (
    <PageMetadataRegisterReact.Provider value={registerPageMetadata}>
      <PageContextReact.Provider value={value}>
        {children}
      </PageContextReact.Provider>
    </PageMetadataRegisterReact.Provider>
  );
}

export function usePageContext(): PageContextStoreValue {
  const ctx = useContext(PageContextReact);
  if (!ctx) {
    return {
      pageContext: {
        route: "/app/inbox",
        viewKind: "inbox",
        timezone: "UTC",
      },
      metadata: {},
      registerPageMetadata: () => () => {},
    };
  }
  return ctx;
}

export function useRegisterPageMetadata(patch: PageLiveMetadata): void {
  // Consumes ONLY the stable register context so updating metadata NEVER
  // re-triggers this hook or causes cascading re-renders.
  const registerPageMetadata = useContext(PageMetadataRegisterReact);
  const latestImportCallbackRef = useRef(patch.onQuickImportPreviousMonth);

  useEffect(() => {
    latestImportCallbackRef.current = patch.onQuickImportPreviousMonth;
  }, [patch.onQuickImportPreviousMonth]);

  const hasQuickImport = Boolean(patch.onQuickImportPreviousMonth);
  const serialized = JSON.stringify({
    activeEntityId: patch.activeEntityId ?? null,
    activeProjectId: patch.activeProjectId ?? null,
    selectedTab: patch.selectedTab ?? null,
    dateKey: patch.dateKey ?? null,
    yearMonth: patch.yearMonth ?? null,
    habitsMonthEmpty: patch.habitsMonthEmpty ?? false,
    previousMonthLabel: patch.previousMonthLabel ?? null,
    previousMonthYearMonth: patch.previousMonthYearMonth ?? null,
    previousMonthHabitCount: patch.previousMonthHabitCount ?? 0,
    overdueTasksCount: patch.overdueTasksCount ?? 0,
    unloggedHabitsTodayCount: patch.unloggedHabitsTodayCount ?? 0,
    isOperationBuilder: patch.isOperationBuilder ?? false,
    operationTitle: patch.operationTitle ?? null,
    hasQuickImport,
  });

  useEffect(() => {
    if (!registerPageMetadata) return;
    const parsed = JSON.parse(serialized) as Omit<
      PageLiveMetadata,
      "onQuickImportPreviousMonth"
    > & { hasQuickImport: boolean };
    const { hasQuickImport: includeImport, ...rest } = parsed;
    return registerPageMetadata({
      ...rest,
      onQuickImportPreviousMonth: includeImport
        ? () => latestImportCallbackRef.current?.()
        : null,
    });
  }, [registerPageMetadata, serialized]);
}
