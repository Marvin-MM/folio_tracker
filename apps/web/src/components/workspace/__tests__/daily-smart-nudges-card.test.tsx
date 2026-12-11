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

const { updatePrefsMock, resumeMock, sendTestMock } = vi.hoisted(() => ({
  updatePrefsMock: vi.fn(),
  resumeMock: vi.fn(),
  sendTestMock: vi.fn(),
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
      redisBackend: "upstash",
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
          lastRunAt: 1_796_600_000_000,
          status: "ok",
          summary: "checked=12, delivered=5, skipped=7",
        },
      ],
    };

    const { container } = render(
      <AdminNudgesView
        initialData={analytics}
        initialDiagnostics={diagnostics}
        timezone="UTC"
      />
    );

    expect(screen.getByTestId("admin-pipeline-diagnostics")).toBeTruthy();

    const hiddenRoot = container.querySelector("[data-agent-hidden]");
    expect(hiddenRoot).not.toBeNull();

    const bridge = createUiAgentBridge();
    const exposedAdminButtons = await bridge.agent.query({
      text: "Run Dry-Run Inspection",
    });
    expect(Array.isArray(exposedAdminButtons)).toBe(true);
    expect(exposedAdminButtons).toHaveLength(0);
    bridge.stopObserving();
  });
});
