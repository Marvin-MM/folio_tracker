// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { TodayHabitStripItem } from "@repo/core/services/habit-service";

const { logHabitDayMock, setHabitMissReasonMock, invalidateMock } = vi.hoisted(() => ({
  logHabitDayMock: vi.fn(),
  setHabitMissReasonMock: vi.fn(),
  invalidateMock: vi.fn(),
}));

vi.mock("@/actions/habits", () => ({
  logHabitDayAction: logHabitDayMock,
  setHabitMissReasonAction: setHabitMissReasonMock,
}));

vi.mock("@/hooks/use-workspace-queries", () => ({
  useInvalidateWorkspace: () => invalidateMock,
}));

vi.mock("sonner", () => ({
  toast: {
    error: vi.fn(),
    success: vi.fn(),
  },
}));

import { TodayHabitsStrip } from "../today-habits-strip";

function makeItem(overrides: Partial<TodayHabitStripItem> = {}): TodayHabitStripItem {
  return {
    habit: {
      id: "hab-1",
      userId: "user-1",
      title: "Morning run",
      description: null,
      category: "Health",
      cadenceType: "daily",
      scheduledDaysJson: "[]",
      weeklyTargetCount: null,
      startDate: "2026-11-01",
      preferredTime: "07:00",
      energyNeed: "medium",
      place: "home",
      tagsJson: "[]",
      linkedProjectId: null,
      autoSyncDailyTask: false,
      isArchived: false,
      position: "a0",
      createdAt: 0,
      updatedAt: 0,
    },
    log: null,
    scheduledToday: true,
    currentStreak: 3,
    streakUnit: "days",
    ...overrides,
  };
}

describe("TodayHabitsStrip (done, missed, skipped & miss reason)", () => {
  beforeEach(() => {
    logHabitDayMock.mockReset().mockResolvedValue({
      ok: true,
      data: { log: null, syncedTaskCount: 0 },
    });
    setHabitMissReasonMock.mockReset().mockResolvedValue({
      ok: true,
      data: {},
    });
    invalidateMock.mockReset().mockResolvedValue(undefined);
  });

  afterEach(cleanup);

  it("allows marking a habit done, missed, or skipped from Today", async () => {
    render(
      <TodayHabitsStrip todayDateKey="2026-12-01" initialItems={[makeItem()]} />
    );

    fireEvent.click(screen.getByRole("button", { name: "Mark Morning run missed" }));
    await waitFor(() => {
      expect(logHabitDayMock).toHaveBeenCalledWith({
        habitId: "hab-1",
        dateKey: "2026-12-01",
        status: "missed",
        source: "button",
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "Skip Morning run today" }));
    await waitFor(() => {
      expect(logHabitDayMock).toHaveBeenCalledWith({
        habitId: "hab-1",
        dateKey: "2026-12-01",
        status: "skipped",
        source: "button",
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "Mark Morning run done" }));
    await waitFor(() => {
      expect(logHabitDayMock).toHaveBeenCalledWith({
        habitId: "hab-1",
        dateKey: "2026-12-01",
        status: "done",
        source: "button",
      });
    });
  });

  it("displays existing missed state, clears missed on second tap, and updates miss reason", async () => {
    const missedItem = makeItem({
      log: {
        id: "log-1",
        habitId: "hab-1",
        userId: "user-1",
        dateKey: "2026-12-01",
        status: "missed",
        note: null,
        missReason: null,
        source: "button",
        loggedAt: 1000,
        isBackfilledLate: false,
      },
    });

    render(
      <TodayHabitsStrip todayDateKey="2026-12-01" initialItems={[missedItem]} />
    );

    expect(screen.getByText("1 missed")).toBeTruthy();
    const missedBtn = screen.getByRole("button", {
      name: "Clear missed for Morning run",
    });
    expect(missedBtn.getAttribute("aria-pressed")).toBe("true");

    const reasonSelect = screen.getByLabelText("Reason for missing Morning run");
    fireEvent.change(reasonSelect, { target: { value: "tired" } });
    await waitFor(() => {
      expect(setHabitMissReasonMock).toHaveBeenCalledWith({
        habitId: "hab-1",
        dateKey: "2026-12-01",
        reason: "tired",
      });
    });

    fireEvent.click(missedBtn);
    await waitFor(() => {
      expect(logHabitDayMock).toHaveBeenCalledWith({
        habitId: "hab-1",
        dateKey: "2026-12-01",
        status: null,
        source: "button",
      });
    });
  });
});
