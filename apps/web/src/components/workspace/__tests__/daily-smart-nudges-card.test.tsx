// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  AdminNudgeAnalyticsDto,
  AdminPipelineDiagnosticsDto,
  NudgePreviewDto,
  UserNudgePreferencesDto,
  UserNudgeStatusDto,
} from "@repo/contracts";
import { createUiAgentBridge } from "@/lib/ui-agent/bridge";

const { updatePrefsMock, resumeMock, sendTestMock, syncInngestMock } =
  vi.hoisted(() => ({
    updatePrefsMock: vi.fn(),
    resumeMock: vi.fn(),
    sendTestMock: vi.fn(),
    syncInngestMock: vi.fn(),
  }));

vi.mock("@/actions/nudges", () => ({
  updateNudgePreferencesAction: updatePrefsMock,
  resumeDailyNudgesAction: resumeMock,
  sendTestSystemNudgeAction: sendTestMock,
  getAdminNudgeAnalyticsAction: vi.fn(),
  getAdminPipelineDiagnosticsAction: vi.fn(),
  runAdminNudgeDryRunAction: vi.fn(),
  runAdminNudgeTickNowAction: vi.fn(),
  reconcilePendingRemindersNowAction: vi.fn(),
  syncInngestFunctionsNowAction: syncInngestMock,
}));

vi.mock("next-themes", () => ({
  useTheme: () => ({ resolvedTheme: "light" }),
}));

import { AdminNudgesView } from "@/components/admin/nudges/admin-nudges-view";
import { DailySmartNudgesCard } from "../daily-smart-nudges-card";

beforeAll(() => {
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.checkVisibility = () => true;
  Element.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(() => {
  cleanup();
  updatePrefsMock.mockReset();
  resumeMock.mockReset();
  sendTestMock.mockReset();
  syncInngestMock.mockReset();
});

const basePrefs: UserNudgePreferencesDto = {
  userId: "01JUSER0000000000000000001",
  enabled: true,
  preferredLocalHour: null,
  tone: "balanced",
  privacyMode: false,
  ignoredStreak: 0,
  nextEligibleAt: null,
  autoPausedAt: null,
  updatedAt: 1_796_600_000_000,
};

const basePreview: NudgePreviewDto = {
  category: "habit_streak_save",
  templateKey: "habit_streak_save_bal_1",
  title: "Protect your 7-day streak",
  body: '"Morning Meditation" is still open today. One quick check-in keeps it alive.',
  deepLink: "/app/habits",
  score: 96.4,
  tone: "balanced",
  privacyMode: false,
  smartDefaultHour: 18,
  hasActiveHabits: true,
  hasEveningCheckinOverlap: false,
};

describe("DailySmartNudgesCard (@ui-sdk/react & live preview) and AdminNudgesView (data-agent-hidden)", () => {
  it("updates the Live Algorithm Preview when toggling Tone and Private Lock-Screen Mode and stays agent-ready", async () => {
    const user = userEvent.setup();

    updatePrefsMock.mockResolvedValueOnce({
      ok: true,
      data: {
        preferences: { ...basePrefs, tone: "minimal" },
        preview: {
          ...basePreview,
          tone: "minimal",
          templateKey: "habit_streak_save_min_1",
          title: "Morning Meditation · 7d",
          body: "Scheduled today. Log check-in to continue your 7-day streak.",
        },
      },
    });

    updatePrefsMock.mockResolvedValueOnce({
      ok: true,
      data: {
        preferences: { ...basePrefs, tone: "minimal", privacyMode: true },
        preview: {
          ...basePreview,
          tone: "minimal",
          privacyMode: true,
          templateKey: "habit_streak_save_priv_min_1",
          title: "Streak check-in (7d)",
          body: "One scheduled habit is waiting to be logged today.",
        },
      },
    });

    const baseStatus: UserNudgeStatusDto = {
      eligibleNow: false,
      reason: "recently_active",
      localDateKey: "2026-12-07",
      localHour: 18,
      targetLocalHour: 18,
      timezone: "Africa/Nairobi",
      lastActiveAt: 1_796_600_000_000,
      lastDeliveredAt: null,
      deliveredTodayAt: null,
      explicitEveningCheckinTime: null,
    };

    render(
      <DailySmartNudgesCard
        initialPreferences={basePrefs}
        initialPreview={basePreview}
        initialStatus={baseStatus}
        hasActivePushSubscription={true}
        timezone="Africa/Nairobi"
      />
    );

    expect(screen.getByTestId("nudge-delivery-status").textContent).toContain(
      "inactive for 3h"
    );

    expect(screen.getByTestId("nudge-preview-title").textContent).toBe(
      "Protect your 7-day streak"
    );

    // Agent readiness check via createUiAgentBridge
    const bridge = createUiAgentBridge();
    const controls = await bridge.agent.query({ text: "Daily Smart Nudges" });
    expect(Array.isArray(controls)).toBe(true);
    expect(Array.isArray(controls) ? controls.length : 0).toBeGreaterThan(0);

    // Toggle Tone -> Minimal & Direct
    await user.click(screen.getByRole("tab", { name: "Minimal & Direct" }));
    await waitFor(() => {
      expect(screen.getByTestId("nudge-preview-title").textContent).toBe(
        "Morning Meditation · 7d"
      );
    });

    // Toggle Private Lock-Screen Mode -> ON
    const privacySwitch = screen.getByRole("switch", {
      name: /Private Lock-Screen Mode/i,
    });
    await user.click(privacySwitch);
    await waitFor(() => {
      expect(screen.getByTestId("nudge-preview-title").textContent).toBe(
        "Streak check-in (7d)"
      );
      expect(screen.getByTestId("nudge-preview-body").textContent).not.toContain(
        "Morning Meditation"
      );
    });

    bridge.stopObserving();
  });

  it("wraps AdminNudgesView in data-agent-hidden so agent bridges cannot inspect admin controls", async () => {
    const analytics: AdminNudgeAnalyticsDto = {
      periodDays: 7,
      generatedAtMs: 1_796_600_000_000,
      kpis: {
        pushEnabledUsers: 12,
        optedInUsers: 10,
        deliveredCount: 40,
        clickedCount: 18,
        ctrPercent: 45,
        autoPausedUsers: 1,
      },
      dailySeries: [
        { dateKey: "2026-12-07", delivered: 8, clicked: 4, failedExpired: 0 },
      ],
      categoryPerformance: [
        {
          category: "habit_streak_save",
          delivered: 20,
          clicked: 12,
          ctrPercent: 60,
          lastSentAt: 1_796_600_000_000,
        },
      ],
    };

    const diagnostics: AdminPipelineDiagnosticsDto = {
      generatedAtMs: 1_796_600_000_000,
      inngest: {
        mode: "cloud",
        hasEventKey: true,
        hasSigningKey: true,
        inngestDevEnvSet: false,
        vercelEnv: "production",
        concurrencyLimit: 5,
        cronConcurrencyLimit: 1,
      },
      vapidStatus: "ready",
      serveUrl: "https://folio.renult.xyz/api/inngest",
      syncHealth: {
        state: "stale",
        reasons: [
          "reconcile-undispatched-reminders ran at :20 (outdated */5 schedule instead of */15) — Inngest Cloud is serving an older manifest.",
          "system-daily-nudge-dispatcher has never executed while sibling crons are active — re-sync /api/inngest with Inngest Cloud.",
        ],
        lastSync: null,
      },
      redisBackend: "upstash",
      redisStatus: "healthy",
      redisLatencyMs: 18,
      reminders: {
        scheduledUpcomingCount: 4,
        overdueScheduledCount: 0,
        undispatchedCount: 0,
        activePushSubscriptionsCount: 12,
      },
      cronHeartbeats: [
        {
          jobId: "system-daily-nudge-dispatcher",
          schedule: "0 * * * *",
          lastRunAt: null,
          status: "never",
          summary: null,
        },
        {
          jobId: "reconcile-undispatched-reminders",
          schedule: "*/15 * * * *",
          lastRunAt: Date.parse("2026-12-12T19:20:00.000Z"),
          status: "ok",
          summary: "reminders=0, notifications=0",
        },
      ],
    };

    const user = userEvent.setup();
    syncInngestMock.mockResolvedValueOnce({
      ok: true,
      data: {
        sync: {
          syncedAt: 1_796_600_005_000,
          ok: true,
          status: 200,
          modified: true,
          functionCount: 18,
          serveUrl: "https://folio.renult.xyz/api/inngest",
          message: "Inngest Cloud manifest updated.",
        },
        diagnostics: {
          ...diagnostics,
          syncHealth: {
            state: "pending_verification",
            reasons: [
              "Synced 18 functions with Inngest Cloud — awaiting the next top-of-hour system-daily-nudge-dispatcher tick.",
            ],
            lastSync: {
              syncedAt: 1_796_600_005_000,
              ok: true,
              status: 200,
              modified: true,
              functionCount: 18,
              serveUrl: "https://folio.renult.xyz/api/inngest",
              message: "Inngest Cloud manifest updated.",
            },
          },
        },
      },
    });

    const { container } = render(
      <AdminNudgesView
        initialData={analytics}
        initialDiagnostics={diagnostics}
        timezone="UTC"
      />
    );

    expect(screen.getByTestId("admin-pipeline-diagnostics")).toBeTruthy();
    expect(screen.getByTestId("redis-status-badge").textContent).toContain(
      "Redis: upstash · connected (18ms)"
    );
    expect(screen.getByTestId("inngest-sync-alert").textContent).toContain(
      "outdated function manifest"
    );

    await user.click(screen.getByTestId("sync-inngest-button"));
    await waitFor(() => {
      expect(syncInngestMock).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId("inngest-sync-result").textContent).toContain(
        "HTTP 200 · 18 functions · manifest updated"
      );
      expect(screen.getByTestId("inngest-sync-pending")).toBeTruthy();
    });

    const hiddenRoot = container.querySelector("[data-agent-hidden]");
    expect(hiddenRoot).not.toBeNull();

    const bridge = createUiAgentBridge();
    const exposedAdminButtons = await bridge.agent.query({
      text: "Sync Inngest Functions",
    });
    expect(Array.isArray(exposedAdminButtons)).toBe(true);
    expect(exposedAdminButtons).toHaveLength(0);
    bridge.stopObserving();
  });
});
