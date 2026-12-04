// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  checkDirection,
  checkPattern,
  checkServer,
  mount,
} from "@ui-sdk/core/testing";
import { Button } from "@ui-sdk/react/button";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { createUiAgentBridge } from "@/lib/ui-agent/bridge";
import { AgentCheckbox } from "../agent-checkbox";
import { AgentConfirmHost } from "../agent-confirm-host";
import { AgentInput } from "../agent-input";
import { AgentSelect } from "../agent-select";
import { AgentSwitch } from "../agent-switch";
import { AgentTabs } from "../agent-tabs";
import { HabitStatusPicker } from "../habit-status-picker";
import {
  habitStatusPicker,
  type HabitPickerStatus,
} from "../habit-status-picker.primitive";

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
      textContent:
        '[popover] { display: block !important } [dir="rtl"], [dir="rtl"] * { direction: rtl } [dir="ltr"], [dir="ltr"] * { direction: ltr }',
    })
  );
});

afterEach(() => {
  cleanup();
});

const PICKER_MARKUP = `<root aria-label="Morning run status"><option value="done">Done</option><option value="missed">Missed</option><option value="skipped">Skipped</option><option value="remind_later">Remind later</option></root>`;

describe("HabitStatusPicker core primitive (keyboard, focus, ARIA, SSR, RTL)", () => {
  it("supports roving focus, arrow navigation, Home/End, Space/Enter, and reports keyboard source", async () => {
    const view = mount(
      habitStatusPicker,
      { defaultValue: "done" },
      PICKER_MARKUP
    );
    try {
      expect(view.state.value).toBe("done");
      expect(view.part("option", "done")?.getAttribute("tabindex")).toBe("0");
      expect(view.part("option", "missed")?.getAttribute("tabindex")).toBe("-1");

      await view.keys("Tab", "ArrowRight");
      expect(view.state.value).toBe("missed");
      expect(view.changes.at(-1)).toMatchObject({
        key: "value",
        value: "missed",
        reason: "list-navigation",
        source: "keyboard",
      });
      expect(view.part("option", "missed")?.getAttribute("aria-checked")).toBe(
        "true"
      );
      expect(view.part("option", "missed")?.getAttribute("tabindex")).toBe("0");
      expect(view.part("option", "done")?.getAttribute("tabindex")).toBe("-1");

      await view.keys("End");
      expect(view.state.value).toBe("remind_later");

      await view.keys("ArrowRight");
      expect(view.state.value).toBe("done");

      await view.keys("ArrowLeft");
      expect(view.state.value).toBe("remind_later");

      await view.keys("Home");
      expect(view.state.value).toBe("done");
    } finally {
      view.unmount();
    }
  });

  it("satisfies WAI-ARIA radio-group pattern, SSR, and LTR/RTL direction checks", async () => {
    checkServer(habitStatusPicker, { defaultValue: "done" }, PICKER_MARKUP);
    await checkDirection(
      habitStatusPicker,
      { defaultValue: "done" },
      PICKER_MARKUP
    );

    const view = mount(
      habitStatusPicker,
      { defaultValue: "done" },
      PICKER_MARKUP
    );
    try {
      await checkPattern(view.root, "radio-group");
    } finally {
      view.unmount();
    }
  });
});

describe("UI SDK Agent Bridge, Mira primitives, and security marks", () => {
  const bridge = createUiAgentBridge();

  it.each([
    { outcome: "approval", button: "Approve action", approved: true },
    { outcome: "decline", button: "Decline", approved: false },
    { outcome: "Escape", button: null, approved: false },
  ])("handles $outcome inside the assistant sheet", async ({ button, approved }) => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    const onSheetOpenChange = vi.fn();
    render(
      <>
        <Button data-agent-confirm="Save the fixture?" onClick={onSave}>
          Save fixture
        </Button>
        <Sheet open modal={false} onOpenChange={onSheetOpenChange}>
          <SheetContent data-agent-hidden onInteractOutside={(event) => event.preventDefault()}>
            <SheetTitle>Assistant fixture</SheetTitle>
            <SheetDescription>Check a confirmation above the sheet.</SheetDescription>
            <button type="button">Assistant input</button>
          </SheetContent>
        </Sheet>
        <AgentConfirmHost bridge={bridge} />
      </>
    );

    const input = screen.getByRole("button", { name: "Assistant input" });
    input.focus();
    const completion = bridge.agent.act({ steps: [{ ref: "Save fixture", action: "press" }] });
    const confirmation = await screen.findByRole("alertdialog", { name: "Confirm action on Save fixture" });
    const decline = screen.getByRole("button", { name: "Decline" });
    const approve = screen.getByRole("button", { name: "Approve action" });
    expect(confirmation.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(decline);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(approve);
    expect(onSave).not.toHaveBeenCalled();

    if (button) await user.click(screen.getByRole("button", { name: button }));
    else await user.keyboard("{Escape}");

    expect((await completion).ok).toBe(approved);
    expect(onSave).toHaveBeenCalledTimes(approved ? 1 : 0);
    expect(onSheetOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Assistant fixture" })).toBeDefined();
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it("exposes HabitStatusPicker and Mira controls, masks secrets, hides data-agent-hidden, gates data-agent-confirm, and records human changes", async () => {
    const user = userEvent.setup();
    const onHabitChange = vi.fn();
    const onPublish = vi.fn();

    render(
      <div data-agent-stage-root>
        <HabitStatusPicker
          aria-label="Morning run status"
          defaultValue="done"
          onValueChange={onHabitChange}
        />

        <AgentInput label="Workspace title" defaultValue="Folio" />
        <AgentInput
          label="API token secret"
          defaultValue="sk-live-very-secret-1234"
          secret
        />

        <section data-agent-hidden>
          <AgentInput label="Recovery password" defaultValue="top-secret-pw" />
        </section>

        <AgentSelect
          label="Priority"
          defaultValue="medium"
          options={[
            { value: "low", label: "Low" },
            { value: "medium", label: "Medium" },
            { value: "high", label: "High" },
          ]}
        />

        <AgentCheckbox label="Include archived" defaultChecked={false} />
        <AgentSwitch label="Daily digest" defaultChecked />

        <AgentTabs
          ariaLabel="Task views"
          defaultValue="overview"
          tabs={[
            { value: "overview", label: "Overview", content: <p>Overview</p> },
            { value: "history", label: "History", content: <p>History</p> },
          ]}
        />

        <Button
          data-agent-confirm="Publishes this blueprint to the public Explore directory"
          onClick={onPublish}
        >
          Publish blueprint
        </Button>

        <AgentConfirmHost bridge={bridge} />
      </div>
    );

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const snapshot = bridge.agent
      .snapshot()
      .filter(
        (entry) =>
          !entry.offPage &&
          entry.component !== "more" &&
          entry.component !== "closed"
      );

    for (const entry of snapshot) {
      expect(
        entry.label,
        `${entry.component} (${entry.ref}) is missing an accessible label`
      ).toBeTruthy();
    }

    const labels = snapshot.map((entry) => entry.label);
    expect(labels).toContain("Morning run status");
    expect(labels).toContain("Workspace title");
    expect(labels).toContain("API token secret");
    expect(labels).toContain("Priority");
    expect(labels).toContain("Include archived");
    expect(labels).toContain("Daily digest");
    expect(labels).toContain("Publish blueprint");

    // Security mark 1: data-agent-hidden MUST exclude components from snapshot
    expect(labels).not.toContain("Recovery password");

    // Security mark 2: data-agent-secret MUST redact filled values
    const secretEntry = snapshot.find(
      (entry) => entry.label === "API token secret"
    );
    expect(secretEntry?.value).toBe("[redacted]");

    // Custom primitive appears with setValue action and closed items
    const pickerEntry = snapshot.find(
      (entry) => entry.label === "Morning run status"
    );
    expect(pickerEntry?.component).toBe("habit-status-picker");
    expect(pickerEntry?.actions).toContain("setValue");
    expect(pickerEntry?.value).toBe("done");

    // Agent acts on HabitStatusPicker -> details.source === "agent"
    bridge.drainRecentUiChanges();
    const actResult = await bridge.agent.act({
      steps: [
        {
          ref: "Morning run status",
          action: "setValue",
          args: ["missed"],
        },
      ],
    });
    expect(actResult.ok, actResult.error?.message).toBe(true);
    expect(onHabitChange).toHaveBeenCalledTimes(1);
    const [nextStatus, details] = onHabitChange.mock.calls[0] as [
      HabitPickerStatus,
      { source: string },
    ];
    expect(nextStatus).toBe("missed");
    expect(details.source).toBe("agent");

    // Agent-initiated changes are excluded from the human ring buffer
    expect(bridge.drainRecentUiChanges()).toHaveLength(0);

    // Closed primitive refuses unknown statuses
    const invalidAct = await bridge.agent.act({
      steps: [
        {
          ref: "Morning run status",
          action: "setValue",
          args: ["not_a_real_status"],
        },
      ],
    });
    expect(invalidAct.ok).toBe(false);

    // Human interaction IS captured by the ring buffer
    await user.click(screen.getByRole("radio", { name: "Skipped" }));
    const humanChanges = bridge.drainRecentUiChanges();
    expect(humanChanges.length).toBeGreaterThanOrEqual(1);
    expect(humanChanges.at(-1)?.valuePreview).toBe("skipped");
    expect(humanChanges.at(-1)?.source).not.toBe("agent");

    // Security mark 3: data-agent-confirm blocks without approval and runs on approval
    const publishStep = {
      steps: [{ ref: "Publish blueprint", action: "press" }],
    };

    const declinedPromise = bridge.agent.act(publishStep);
    const declineButton = await screen.findByRole("button", {
      name: "Decline",
    });
    expect(
      screen.getByText(
        "Publishes this blueprint to the public Explore directory"
      )
    ).toBeTruthy();
    await user.click(declineButton);
    const declinedResult = await declinedPromise;
    expect(declinedResult.ok).toBe(false);
    expect(onPublish).not.toHaveBeenCalled();

    const approvedPromise = bridge.agent.act(publishStep);
    const approveButton = await screen.findByRole("button", {
      name: "Approve action",
    });
    await user.click(approveButton);
    const approvedResult = await approvedPromise;
    expect(approvedResult.ok, approvedResult.error?.message).toBe(true);
    await waitFor(() => expect(onPublish).toHaveBeenCalledTimes(1));

    // Visual staging helper applies and reverts cleanly
    const staged = await bridge.stageChanges([
      { ref: "Workspace title", value: "Folio AI" },
    ]);
    expect(staged.applied).toHaveLength(1);
    expect(
      (screen.getByLabelText("Workspace title") as HTMLInputElement).value
    ).toBe("Folio AI");
    await staged.revert();
    expect(
      (screen.getByLabelText("Workspace title") as HTMLInputElement).value
    ).toBe("Folio");
  });
});
