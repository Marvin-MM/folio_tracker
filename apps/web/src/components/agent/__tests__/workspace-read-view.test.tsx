// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { WorkspaceReadInputSchema } from "@repo/contracts";
import { SafeMarkdown } from "@/components/operations/safe-markdown";
import { WorkspaceReadView } from "../workspace-read-view";

afterEach(cleanup);

it("renders a verified note-to-reminder flow and keeps workspace labels as text", () => {
  render(<WorkspaceReadView result={{
    kind: "workspace.read", mode: "flow", scopeLabel: "Marigold", timezone: "Africa/Kampala",
    query: WorkspaceReadInputSchema.parse({ mode: "flow", entities: ["notes", "reminders"] }),
    sections: [
      {
        entity: "notes", total: 1, hasMore: false, groups: [], rows: [
          { key: "note", title: "<Meeting recap>", project: "Marigold", status: null, target: null, at: null, reminderCount: 1 },
        ],
      },
      {
        entity: "reminders", total: 1, hasMore: false, groups: [], rows: [
          { key: "reminder", title: "<Meeting recap>", project: "Marigold", status: "scheduled", target: "note", at: 1796500000000, reminderCount: null },
        ],
      },
    ],
  }} />);
  expect(screen.getByRole("heading", { name: "Notes · 1" })).toBeTruthy();
  expect(screen.getByText("1 active reminder")).toBeTruthy();
  expect(screen.getByText("Note · <Meeting recap>")).toBeTruthy();
});

it("renders chat Markdown without turning model-supplied destinations into links", () => {
  render(<SafeMarkdown allowLinks={false} content={"## Project summary\n\n- **Two** projects\n- [Details](https://example.test/details)"} />);
  expect(screen.getByRole("heading", { name: "Project summary" })).toBeTruthy();
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  expect(screen.getByText("Details")).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
});
