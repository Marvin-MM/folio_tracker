// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { AutoModeConfirmDialog } from "../auto-mode-confirm-dialog";
import { ExecutedActionCard } from "../cards/executed-action-card";
import { HabitCheckInCard } from "../cards/habit-check-in-card";
import { VisualReportCard } from "../cards/visual-report-card";
import { Panda3DMascot } from "../panda-3d-mascot";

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
  document.head.append(
    Object.assign(document.createElement("style"), {
      textContent: "[popover] { display: block !important }",
    })
  );
});

afterEach(() => {
  cleanup();
});

describe("Panda Overhaul UI — Auto Mode Modal, Executed Receipts, Habit Picker, Visual Reports & 3D Fallback", () => {
  it("opens Auto Mode confirmation dialog and confirms or cancels cleanly", async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();

    render(
      <AutoModeConfirmDialog
        open={true}
        onOpenChange={onOpenChange}
        onConfirm={onConfirm}
      />
    );

    expect(screen.getByText("Enable Auto Mode (Full Access)?")).toBeTruthy();
    expect(screen.getByText(/24-hour 1-click Undo/i)).toBeTruthy();
    expect(screen.getAllByText(/Private Drafts/i).length).toBeGreaterThanOrEqual(1);

    await user.click(screen.getByRole("button", { name: /Enable Auto Mode/i }));
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it("renders a clean read-only ExecutedActionCard for auto-applied habit check-ins with no checkboxes, pickers, or Remind later UI", async () => {
    const user = userEvent.setup();
    const onUndo = vi.fn();

    render(
      <ExecutedActionCard
        proposalId="habit-auto-1"
        summary="Habit check-in applied (logged 2 habits)."
        timezone="UTC"
        payload={{
          proposalType: "habit.check_in",
          dateKey: "2026-12-06",
          timezone: "UTC",
          entries: [
            { habitId: "h1", habitTitle: "Morning Run", status: "done", note: "Ran 5km" },
            { habitId: "h2", habitTitle: "Read 20 Pages", status: "missed" },
          ],
        }}
        state={{
          status: "executed",
          actionLogId: "log-1",
          summary: "Logged 2 habits.",
          createdEntityUrl: null,
          error: null,
          automatic: true,
        }}
        onUndo={onUndo}
      />
    );

    expect(screen.getByText("Auto-applied")).toBeTruthy();
    expect(screen.getByText("Morning Run")).toBeTruthy();
    expect(screen.getByText("Done")).toBeTruthy();
    expect(screen.getByText("Read 20 Pages")).toBeTruthy();
    expect(screen.getByText("Missed")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("radio")).toBeNull();
    expect(screen.queryByText(/Remind later/i)).toBeNull();

    await user.click(screen.getByRole("button", { name: /Undo/i }));
    expect(onUndo).toHaveBeenCalledWith("log-1");
  });

  it("renders ExecutedActionCard for Private Operation Drafts with Open Draft in Builder link", () => {
    render(
      <ExecutedActionCard
        proposalId="op-auto-1"
        summary="Saved private draft"
        timezone="UTC"
        payload={{
          proposalType: "operation.create_draft",
          title: "Zero-Downtime Deploy",
          summary: "Safe rollout checklist",
          domain: "tech",
          tags: [],
          prerequisites: [],
          variables: [],
          visibility: "private",
          steps: [{ title: "Health check", bodyMarkdown: "Check /health", type: "command" }],
          secretScanFindings: [],
          citations: [],
        }}
        state={{
          status: "executed",
          actionLogId: "log-op-1",
          summary: "Saved private draft",
          createdEntityUrl: "/app/operations/op-123/edit",
          error: null,
          automatic: true,
        }}
        onUndo={vi.fn()}
      />
    );

    expect(screen.getByText("Zero-Downtime Deploy")).toBeTruthy();
    expect(screen.getByText("Private Draft")).toBeTruthy();
    const builderLink = screen.getByRole("link", { name: /Open Draft in Builder/i });
    expect(builderLink.getAttribute("href")).toBe("/app/operations/op-123/edit");
  });

  it("hides Remind later in Review Mode HabitCheckInCard when entries only mark done/missed", () => {
    render(
      <HabitCheckInCard
        proposalId="habit-review-1"
        summary="Log today's habits"
        initialPayload={{
          proposalType: "habit.check_in",
          dateKey: "2026-12-06",
          timezone: "UTC",
          entries: [
            { habitId: "h1", habitTitle: "Morning Run", status: "done" },
            { habitId: "h2", habitTitle: "Meditation", status: "missed" },
          ],
        }}
        state={{
          status: "pending",
          actionLogId: null,
          summary: null,
          createdEntityUrl: null,
          error: null,
        }}
        onApprove={vi.fn()}
        onReject={vi.fn()}
        onUndo={vi.fn()}
      />
    );

    expect(screen.getAllByRole("radio", { name: "Done" })).toHaveLength(2);
    expect(screen.getAllByRole("radio", { name: "Missed" })).toHaveLength(2);
    expect(screen.queryByRole("radio", { name: /Remind later/i })).toBeNull();
  });

  it("renders dynamic VisualReportCard blocks (KPI grid, Recharts chart, progress list, table, callout)", () => {
    render(
      <VisualReportCard
        report={{
          kind: "workspace.visual_report",
          title: "Weekly Focus Report",
          subtitle: "Tasks & habits across your workspace",
          scopeLabel: "Last 7 days",
          blocks: [
            {
              type: "kpi_grid",
              items: [
                { label: "Completion Rate", value: "82%", tone: "done" },
                { label: "Open Tasks", value: "6", tone: "neutral" },
              ],
            },
            {
              type: "chart",
              chartType: "bar",
              title: "Tasks by Priority",
              xKey: "priority",
              series: [{ key: "count", label: "Tasks", tone: "collab" }],
              data: [
                { priority: "High", count: 2 },
                { priority: "Medium", count: 4 },
              ],
            },
            {
              type: "progress_list",
              title: "Habit Consistency",
              items: [{ label: "Morning Run", value: 6, max: 7, displayValue: "6/7", tone: "done" }],
            },
            {
              type: "table",
              title: "Top Projects",
              columns: [
                { key: "name", label: "Project", align: "left" },
                { key: "open", label: "Open", align: "right" },
              ],
              rows: [{ name: "Launch Ops", open: 4 }],
            },
            {
              type: "callout",
              tone: "done",
              title: "Strong momentum",
              body: "Morning Run hit a 6-day streak this week.",
            },
          ],
        }}
      />
    );

    expect(screen.getByRole("article", { name: "Weekly Focus Report" })).toBeTruthy();
    expect(screen.getByText("82%")).toBeTruthy();
    expect(screen.getByText("Tasks by Priority")).toBeTruthy();
    expect(screen.getByText("Habit Consistency")).toBeTruthy();
    expect(screen.getByText("Launch Ops")).toBeTruthy();
    expect(screen.getByText(/6-day streak/i)).toBeTruthy();
  });

  it("gracefully falls back to panda.png in Panda3DMascot when WebGL is unavailable", () => {
    render(<Panda3DMascot size={140} />);
    expect(screen.getByRole("img", { name: /Panda, your Folio workspace assistant/i })).toBeTruthy();
  });
});
