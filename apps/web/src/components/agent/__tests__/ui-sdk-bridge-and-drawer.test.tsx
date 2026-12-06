// @vitest-environment jsdom

import { useState } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createUiAgentBridge } from "@/lib/ui-agent/bridge";
import {
  AgentButton,
  AgentConfirmHost,
  AgentInput,
  AgentSelect,
  AgentTabs,
} from "@/components/ui-agent";
import { HabitCheckInCard } from "../cards/habit-check-in-card";
import { TaskAndNoteProposalCard } from "../cards/task-and-note-proposal-card";
import { WorkspaceChangeCard } from "../cards/workspace-change-card";
import { WorkspaceBundleCard } from "../cards/workspace-bundle-card";
import { WorkspaceAnalyticsCard } from "../cards/workspace-analytics-card";
import { ConversationTurns } from "../conversation-turns";
import type { UIMessage } from "ai";
import type { ReviseOperationDraftProposal } from "@repo/contracts";
import {
  PageContextProvider,
  usePageContext,
  useRegisterPageMetadata,
} from "../page-context-provider";
import { getPageAwareSuggestions } from "../page-suggestions";
import { useWorkspaceUIStore } from "@/stores/workspace-ui-store";

vi.mock("next/navigation", () => ({
  usePathname: () => "/app/habits",
}));

declare global {
  var __UI_SDK_STRICT__: boolean | undefined;
}

beforeAll(() => {
  globalThis.__UI_SDK_STRICT__ = true;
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
  useWorkspaceUIStore.getState().setWebMcpEnabled(false);
});

describe("Phase 3 — UI SDK Bridge, Security Marks, Stage/Revert & Generative UI Cards", () => {
  it("keeps earlier responses visible by default, allows collapsing them, and copies the original prompt", async () => {
    const user = userEvent.setup();
    const message = (id: string, role: UIMessage["role"], text: string): UIMessage =>
      ({ id, role, parts: [{ type: "text", text }] });
    const first = message("old-prompt", "user", "First prompt\nwith spacing");
    const firstReply = message("old-reply", "assistant", "Earlier answer");
    const renderMessage = (item: UIMessage) => <p key={item.id}>{item.parts[0]?.type === "text" ? item.parts[0].text : null}</p>;
    const { rerender } = render(<ConversationTurns messages={[first, firstReply]} renderMessage={renderMessage} />);
    expect(screen.queryByRole("button", { name: /response to first prompt/i })).toBeNull();

    rerender(<ConversationTurns messages={[first, firstReply, message("new-prompt", "user", "Next prompt"),
      message("new-reply", "assistant", "Current answer")]} renderMessage={renderMessage} />);
    const trigger = screen.getByRole("button", { name: /response to first prompt/i });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("Earlier answer")).toBeTruthy();
    expect(screen.getByText("Current answer")).toBeTruthy();
    trigger.focus();
    await user.keyboard("{Enter}");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Earlier answer")).toBeNull();
    await user.keyboard("{Enter}");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await user.click(screen.getAllByRole("button", { name: "Copy prompt" })[0]!);
    expect(await navigator.clipboard.readText()).toBe("First prompt\nwith spacing");
  });

  it("shows the complete dependent plan behind one guarded approval", async () => {
    const user = userEvent.setup();
    const onApprove = vi.fn();
    render(<WorkspaceBundleCard payload={{ proposalType: "workspace.bundle", timezone: "UTC", changes: [
      { id: "project", kind: "project.create", name: "Launch" },
      { id: "task", kind: "task.create", title: "Review copy", projectRef: "project", projectName: "Launch" },
      { id: "note", kind: "note.create", title: "Release notes", projectRef: "project", projectName: "Launch", content: "Overview", tags: [] },
      { id: "reminder", kind: "reminder.schedule", targetType: "note", targetRef: "note",
        targetTitle: "Release notes", remindAtUtcMs: Date.UTC(2026, 11, 20, 20) },
    ] }} state={{ status: "pending", actionLogId: null, summary: null, createdEntityUrl: null, error: null }}
      onApprove={onApprove} onReject={vi.fn()} onUndo={vi.fn()} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(4);
    expect(screen.getByText("Reminder for note · Release notes")).toBeTruthy();
    const approve = screen.getByRole("button", { name: "Approve plan (4)" });
    expect(approve.getAttribute("data-agent-confirm")).toBeTruthy();
    await user.click(approve);
    expect(onApprove).toHaveBeenCalledOnce();
  });

  it("exposes the exact data behind a Panda analytics chart", async () => {
    const user = userEvent.setup();
    render(<WorkspaceAnalyticsCard result={{ kind: "workspace.analytics", title: "Task completions", scopeLabel: "Your workspace",
      timezone: "UTC", description: "Tasks by recorded completion date.", period: { from: "2026-12-01", through: "2026-12-02" },
      points: [{ id: "2026-12-01", label: "2026-12-01", value: 2 }, { id: "2026-12-02", label: "2026-12-02", value: 0 }],
    }} />);
    expect(screen.getByRole("article", { name: "Task completions" })).toBeTruthy();
    const summary = screen.getByText("Daily values");
    await user.click(summary);
    expect(summary.parentElement?.hasAttribute("open")).toBe(true);
    expect(screen.getByRole("row", { name: "Dec 1 2" })).toBeTruthy();
    expect(screen.getByRole("row", { name: "Dec 2 0" })).toBeTruthy();
  });

  it("shows step details and hides changes excluded from an applied draft revision", async () => {
    const user = userEvent.setup();
    const approve = vi.fn();
    const payload: ReviseOperationDraftProposal = {
      proposalType: "operation.revise_draft", operationId: "operation", operationTitle: "Rehearsal",
      expectedEditVersion: 1, saveAsCopy: false, changes: [
        { kind: "update", stepKey: "prep", patch: { title: "Prepare", timerSeconds: 15 } },
        { kind: "move", stepKey: "finish", afterStepKey: "prep" },
      ],
    };
    const state = { status: "pending" as const, actionLogId: null, summary: null, createdEntityUrl: null, error: null };
    const handlers = { onApprove: approve, onReject: vi.fn(), onUndo: vi.fn() };
    const { rerender } = render(<WorkspaceChangeCard proposalId="revision" payload={payload} state={state} {...handlers} />);
    expect(screen.getByText("After step prep")).toBeTruthy();
    expect(screen.getByText("timer seconds ·")).toBeTruthy();
    await user.click(screen.getByRole("checkbox", { name: "Move · step finish" }));
    await user.click(screen.getByRole("button", { name: "Save selected (1) as draft" }));
    expect(approve.mock.lastCall?.[0].changes).toEqual([payload.changes[0]]);
    rerender(<WorkspaceChangeCard proposalId="revision" payload={payload}
      state={{ ...state, status: "executed", actionLogId: "done" }} {...handlers} />);
    expect(screen.queryByText("After step prep")).toBeNull();
  });
  it("approves two, three, or all related changes without retaining deselected fields", async () => {
    const user = userEvent.setup();
    const approve = vi.fn();
    render(<TaskAndNoteProposalCard proposalId="group" summary="Prepare handoff" timezone="UTC"
      initialPayload={{ proposalType: "task.actions", timezone: "UTC", actions: [{
        id: "handoff", kind: "create", selected: true, title: "Prepare handoff", assigneeId: "mira",
        assigneeName: "Mira", projectId: "project", dueAtUtcMs: Date.UTC(2026, 11, 10, 22),
        note: { title: "Handoff instructions", content: "Bring slides.", remindAtUtcMs: Date.UTC(2026, 11, 10, 21) },
      }] }}
      state={{ status: "pending", actionLogId: null, summary: null, createdEntityUrl: null, error: null }}
      onApprove={approve} onReject={vi.fn()} onUndo={vi.fn()} />);
    const approveCount = (n: number) => screen.getByRole("button", { name: `Approve selected (${n})` });
    await user.click(screen.getByRole("button", { name: "Clear selection" }));
    expect((approveCount(0) as HTMLButtonElement).disabled).toBe(true);
    const note = screen.getByRole("checkbox", { name: "Note · Handoff instructions" });
    await user.click(note);
    await user.click(approveCount(2));
    expect(approve.mock.lastCall?.[0].actions[0]).toMatchObject({
      includeTask: false, assigneeId: undefined, dueAtUtcMs: undefined,
      note: { title: "Handoff instructions", remindAtUtcMs: Date.UTC(2026, 11, 10, 21) },
    });
    await user.click(screen.getByRole("checkbox", { name: /^Prepare handoff$/ }));
    await user.click(screen.getByRole("checkbox", { name: /^Due/ }));
    await user.click(screen.getByRole("checkbox", { name: /^Note reminder/ }));
    await user.click(approveCount(3));
    expect(approve.mock.lastCall?.[0].actions[0]).toMatchObject({
      includeTask: true, assigneeId: "mira", dueAtUtcMs: undefined,
      note: { title: "Handoff instructions", remindAtUtcMs: undefined },
    });
    await user.click(screen.getByRole("button", { name: "Select all" }));
    await user.click(approveCount(5));
    expect(approve.mock.lastCall?.[0].actions[0]).toMatchObject({
      includeTask: true, assigneeId: "mira", dueAtUtcMs: Date.UTC(2026, 11, 10, 22),
      note: { remindAtUtcMs: Date.UTC(2026, 11, 10, 21) },
    });
  });

  it("keeps navigation out of staged edits when no builder is mounted", async () => {
    const bridge = createUiAgentBridge();
    const history = bridge.getStageHistory();
    render(<AgentTabs ariaLabel="Project sections" defaultValue="tasks" tabs={[
      { value: "tasks", label: "Tasks", content: "Task list" },
      { value: "notes", label: "Notes", content: "Note list" },
    ]} />);
    const control = bridge.agent.snapshot().find(({ label }) => label === "Project sections");
    expect(control?.actions).toContain("setValue");

    await act(async () => {
      const result = await bridge.agent.act({ steps: [
        { ref: control!.ref, action: "setValue", args: ["notes"] },
      ] });
      expect(result.ok).toBe(true);
    });

    expect(screen.getByRole("tab", { name: "Notes" }).getAttribute("aria-selected")).toBe("true");
    expect(history.entries()).toHaveLength(0);
    history.destroy();
    bridge.stopObserving();
  });

  it("executes ui_snapshot, ui_query, and ui_act while enforcing data-agent-hidden, data-agent-secret, and data-agent-confirm", async () => {
    const bridge = createUiAgentBridge();
    const saveSpy = vi.fn();

    function OperationBuilderHarness() {
      const [title, setTitle] = useState("Initial Sourdough");
      const [domain, setDomain] = useState("cooking");
      const [mode, setMode] = useState("elapsed");
      const [apiSecret, setApiSecret] = useState("sk_live_top_secret");
      const [hiddenNote, setHiddenNote] = useState("admin-vault-only");

      return (
        <div>
          <div data-agent-stage-root="">
            <AgentInput
              label="Operation Title"
              value={title}
              onValueChange={setTitle}
            />
            <AgentSelect
              label="Operation Domain"
              value={domain}
              onValueChange={(next) => next && setDomain(next)}
              options={[
                { value: "cooking", label: "Cooking" },
                { value: "tech", label: "Tech" },
                { value: "fitness", label: "Fitness" },
              ]}
            />
            <AgentTabs
              ariaLabel="Scoring Mode"
              value={mode}
              onValueChange={(next) => next && setMode(next)}
              tabs={[
                { value: "elapsed", label: "Elapsed-to-Date" },
                { value: "full_month", label: "Full Month" },
              ]}
            />
            <AgentInput
              label="Runtime API Secret"
              secret
              value={apiSecret}
              onValueChange={setApiSecret}
            />
            <AgentButton
              type="button"
              confirmPrompt="Save changes to this operation?"
              onClick={saveSpy}
            >
              Save Operation
            </AgentButton>
          </div>
          <div data-agent-hidden="">
            <AgentInput
              label="Hidden Admin Secret"
              value={hiddenNote}
              onValueChange={setHiddenNote}
            />
          </div>
          <AgentConfirmHost bridge={bridge} />
        </div>
      );
    }

    render(<OperationBuilderHarness />);

    // 1. ui_snapshot excludes data-agent-hidden and redacts data-agent-secret as "[redacted]"
    const snapshot = bridge.agent.snapshot();
    const labels = snapshot.map((c) => c.label);
    expect(labels).toContain("Operation Title");
    expect(labels).not.toContain("Hidden Admin Secret");

    const secretComp = snapshot.find((c) => c.label === "Runtime API Secret");
    expect(secretComp?.value).toBe("[redacted]");
    expect(JSON.stringify(snapshot)).not.toContain("sk_live_top_secret");
    expect(JSON.stringify(snapshot)).not.toContain("admin-vault-only");

    // 2. ui_query locates select options cleanly
    const queried = await bridge.agent.query({ text: "Operation Domain" });
    expect(Array.isArray(queried)).toBe(true);
    if (Array.isArray(queried)) {
      expect(queried.some((c) => c.label === "Operation Domain")).toBe(true);
    }

    // 3. Stage edits via stageChanges inside data-agent-stage-root and revert cleanly without calling saveSpy
    const history = bridge.getStageHistory();
    await bridge.stageChanges([
      { ref: "Operation Title", value: "Sunday Artisan Sourdough v2" },
    ]);
    await waitFor(() => {
      expect(
        (screen.getByLabelText("Operation Title") as HTMLInputElement).value
      ).toBe("Sunday Artisan Sourdough v2");
    });
    expect(history.entries().some((e) => e.source === "agent")).toBe(true);
    expect(saveSpy).not.toHaveBeenCalled();

    // Agent-initiated changes are excluded from human recentUiChanges
    expect(bridge.drainRecentUiChanges()).toHaveLength(0);

    // Revert staged changes restores original title cleanly without DB mutation
    await history.undoSource("agent");
    await waitFor(() => {
      expect(
        (screen.getByLabelText("Operation Title") as HTMLInputElement).value
      ).toBe("Initial Sourdough");
    });
    expect(saveSpy).not.toHaveBeenCalled();

    // 4. Human edit captured by agent.subscribe() while secret human edit stays "[redacted]"
    const user = userEvent.setup();
    await user.clear(screen.getByLabelText("Operation Title"));
    await user.type(screen.getByLabelText("Operation Title"), "Human Edit");
    await user.type(screen.getByLabelText("Runtime API Secret"), "X");

    const observed = bridge.drainRecentUiChanges();
    expect(
      observed.some(
        (c) => c.label === "Operation Title" && c.valuePreview === "Human Edit"
      )
    ).toBe(true);
    const secretEvent = observed.find((c) => c.label === "Runtime API Secret");
    if (secretEvent) {
      expect(secretEvent.valuePreview).toBe("[redacted]");
    }
    expect(JSON.stringify(observed)).not.toContain("sk_live_top_secret");

    // 5. data-agent-confirm pauses ui_act on Save until user clicks Approve action in AgentConfirmHost
    const pressPromise = bridge.agent.act({
      steps: [{ ref: "Save Operation", action: "press" }],
    });

    const approveButton = await screen.findByRole("button", {
      name: "Approve action",
    });
    expect(
      screen.getByText("Save changes to this operation?")
    ).toBeTruthy();
    expect(saveSpy).not.toHaveBeenCalled();

    await user.click(approveButton);
    const pressResult = await pressPromise;
    expect(pressResult.ok).toBe(true);
    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(1));

    bridge.stopObserving();
  });

  it("renders HabitCheckInCard with editable HabitStatusPicker & micro-note, then transitions to Sage Applied + Undo", async () => {
    const user = userEvent.setup();
    const approveSpy = vi.fn();
    const undoSpy = vi.fn();

    const { rerender } = render(
      <HabitCheckInCard
        proposalId="prop-habit-1"
        summary="Log today's habits"
        initialPayload={{
          proposalType: "habit.check_in",
          dateKey: "2026-12-02",
          timezone: "UTC",
          entries: [
            {
              habitId: "h-vocab",
              habitTitle: "Learn a new word",
              status: "remind_later",
              note: "Learned meaning of 'Polyglot'",
              reasoning: "Before 19:00 cutoff",
            },
          ],
        }}
        state={{
          status: "pending",
          actionLogId: null,
          summary: null,
          createdEntityUrl: null,
          error: null,
        }}
        onApprove={approveSpy}
        onReject={vi.fn()}
        onUndo={undoSpy}
      />
    );

    // Adjust status to Done via our custom HabitStatusPicker
    await user.click(screen.getByRole("radio", { name: "Done" }));
    await user.click(screen.getByRole("button", { name: "Approve Check-In" }));

    expect(approveSpy).toHaveBeenCalledTimes(1);
    expect(approveSpy.mock.calls[0]?.[0]).toMatchObject({
      proposalType: "habit.check_in",
      entries: [
        {
          habitId: "h-vocab",
          status: "done",
          note: "Learned meaning of 'Polyglot'",
        },
      ],
    });

    // Deterministic Applied + 1-click Undo state
    rerender(
      <HabitCheckInCard
        proposalId="prop-habit-1"
        summary="Log today's habits"
        initialPayload={{
          proposalType: "habit.check_in",
          dateKey: "2026-12-02",
          timezone: "UTC",
          entries: [
            {
              habitId: "h-vocab",
              habitTitle: "Learn a new word",
              status: "done",
              note: "Learned meaning of 'Polyglot'",
            },
          ],
        }}
        state={{
          status: "executed",
          actionLogId: "log-123",
          summary: "Habit check-in applied (logged 1 habit).",
          createdEntityUrl: null,
          error: null,
        }}
        onApprove={approveSpy}
        onReject={vi.fn()}
        onUndo={undoSpy}
      />
    );

    expect(screen.getByText("Applied")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(undoSpy).toHaveBeenCalledWith("log-123");
  });

  it("generates zero-token page-aware idle suggestions and keeps WebMCP disabled by default", () => {
    expect(useWorkspaceUIStore.getState().webMcpEnabled).toBe(false);

    const habitsEmpty = getPageAwareSuggestions(
      { route: "/app/habits", viewKind: "habits", timezone: "UTC" },
      {
        yearMonth: "2026-12",
        habitsMonthEmpty: true,
        previousMonthLabel: "November 2026",
        previousMonthYearMonth: "2026-11",
        previousMonthHabitCount: 5,
      }
    );
    expect(habitsEmpty.featuredCard?.kind).toBe("empty_habits_month");
    expect(habitsEmpty.featuredCard?.previousMonthHabitCount).toBe(5);

    const todaySuggestions = getPageAwareSuggestions(
      { route: "/app/today", viewKind: "today", timezone: "UTC" },
      { overdueTasksCount: 3, unloggedHabitsTodayCount: 4 }
    );
    expect(todaySuggestions.chips.some((c) => c.label.includes("3 overdue"))).toBe(
      true
    );
    expect(
      todaySuggestions.chips.some((c) => c.label.includes("4 unlogged"))
    ).toBe(true);
  });

  it("registers live page metadata via useRegisterPageMetadata without causing an infinite re-render loop", async () => {
    const user = userEvent.setup();
    const importSpy = vi.fn();
    let producerRenders = 0;

    function HabitsMetadataProducer() {
      producerRenders += 1;
      // Inline arrow recreates every render; stable register context + ref must prevent loops.
      useRegisterPageMetadata({
        yearMonth: "2026-12",
        selectedTab: "elapsed",
        habitsMonthEmpty: true,
        previousMonthLabel: "November 2026",
        previousMonthYearMonth: "2026-11",
        previousMonthHabitCount: 5,
        onQuickImportPreviousMonth: () => importSpy("2026-11"),
      });
      return <div data-testid="producer-mounted">Producer</div>;
    }

    function DrawerConsumer() {
      const { pageContext, metadata } = usePageContext();
      return (
        <div>
          <span data-testid="ctx-view">{pageContext.viewKind}</span>
          <span data-testid="ctx-tab">{pageContext.selectedTab ?? ""}</span>
          <span data-testid="ctx-month">{metadata.yearMonth ?? ""}</span>
          <button
            type="button"
            onClick={() => metadata.onQuickImportPreviousMonth?.()}
          >
            Trigger Quick Import
          </button>
        </div>
      );
    }

    render(
      <PageContextProvider timezone="Africa/Nairobi">
        <HabitsMetadataProducer />
        <DrawerConsumer />
      </PageContextProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("ctx-view").textContent).toBe("habits");
      expect(screen.getByTestId("ctx-tab").textContent).toBe("elapsed");
      expect(screen.getByTestId("ctx-month").textContent).toBe("2026-12");
    });

    // Producer should NOT re-render endlessly when metadata updates
    expect(producerRenders).toBeLessThanOrEqual(2);

    await user.click(
      screen.getByRole("button", { name: "Trigger Quick Import" })
    );
    expect(importSpy).toHaveBeenCalledWith("2026-11");
  });
});
