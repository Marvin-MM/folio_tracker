// @vitest-environment jsdom

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { UIMessage } from "ai";
import { AssistantMessage, isVisiblyWorking, toSegments, type MessagePart } from "../assistant-message";
import { ChatMarkdown } from "../chat-markdown";
import { StreamedWidget } from "../cards/sandboxed-intelligent-widget";
import { buildPreviewCsp, buildPreviewSrcDoc, parseSandboxMessage } from "../sandboxed-ui";
import { repairStreamingMarkdown, splitMarkdownBlocks } from "../streaming-markdown";

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
});
afterEach(cleanup);

const DOCUMENT = `Your **best** habit is \`Read\` at *100%*.

## This week

1. Finish the draft
2. Review **Garden**

| Habit | Rate |
|:------|-----:|
| Read | 100% |
| Run | 62% |

- one
- two

\`\`\`
code | **raw**
\`\`\`

Done.`;

describe("Markdown while it is being written", () => {
  it("never shows raw syntax at any point of the stream", () => {
    for (let length = 1; length <= DOCUMENT.length; length += 1) {
      const { container, unmount } = render(<ChatMarkdown content={DOCUMENT.slice(0, length)} streaming />);
      const outsideCode = container.cloneNode(true) as HTMLElement;
      outsideCode.querySelectorAll("pre").forEach((node) => node.remove());
      const text = outsideCode.textContent ?? "";
      expect(text, `at ${length}: ${JSON.stringify(DOCUMENT.slice(Math.max(0, length - 25), length))}`).not.toMatch(/\*\*|`|^\s*\||\|\s*:?-|^#/m);
      // "text\n-" must not turn the line above into a heading.
      if (length < DOCUMENT.indexOf("## This week") + 4) expect(container.querySelector("h3,h4,h5")).toBeNull();
      unmount();
    }
  });

  it("ends up identical to the finished document", () => {
    const live = render(<ChatMarkdown content={DOCUMENT} streaming />).container;
    const done = render(<ChatMarkdown content={DOCUMENT} />).container;
    expect(live.textContent).toBe(done.textContent);
    expect(done.querySelectorAll("table tbody tr")).toHaveLength(2);
    expect(done.querySelectorAll("ol li")).toHaveLength(2);
  });

  it("splits on blank lines but keeps fences and spaced lists whole", () => {
    expect(splitMarkdownBlocks("a\n\nb")).toEqual(["a", "b"]);
    expect(splitMarkdownBlocks("```\nx\n\ny\n```\n\nz")).toEqual(["```\nx\n\ny\n```", "z"]);
    expect(splitMarkdownBlocks("1. a\n\n2. b\n\n   more\n\nend")).toEqual(["1. a\n\n2. b\n\n   more", "end"]);
  });

  it("repairs only what is unfinished", () => {
    expect(repairStreamingMarkdown("**bold")).toBe("**bold**");
    expect(repairStreamingMarkdown("a **")).toBe("a ");
    expect(repairStreamingMarkdown("see [the docs](https://exa")).toBe("see the docs");
    expect(repairStreamingMarkdown("| a | b |\n|---|")).toBe("");
    expect(repairStreamingMarkdown("5 * 3 is **15**")).not.toContain("****");
    expect(repairStreamingMarkdown("done **well** and `ok`.")).toBe("done **well** and `ok`.");
  });

  it("does not re-render finished blocks as the reply grows", () => {
    const { container, rerender } = render(<ChatMarkdown content={"First paragraph.\n\nSecond"} streaming />);
    const first = container.querySelector("p");
    rerender(<ChatMarkdown content={"First paragraph.\n\nSecond paragraph grows."} streaming />);
    expect(container.querySelector("p")).toBe(first);
  });

  it("renders model-written links as text", () => {
    render(<ChatMarkdown content="[Open](https://example.test) and ![x](https://example.test/p.png)" />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(document.querySelector("img")).toBeNull();
  });
});

const message = (parts: unknown[], id = "a1") => ({ id, role: "assistant", parts }) as unknown as UIMessage;
const props = {
  latest: true, interactive: true, timezone: "UTC", proposalStates: {}, onPrompt: () => {},
  proposalActions: { execute: async () => null, reject: async () => null, undo: async () => null },
};
const lookup = (name: string, state = "output-available") => ({ type: `tool-${name}`, toolCallId: name, state, input: {}, output: state === "output-available" ? {} : undefined });
const visual = (status: string, rows: Array<[string, number]>) => ({
  type: "data-visual-report", id: "ui-1",
  data: {
    kind: "workspace.visual_report", status, title: "Open tasks by project",
    blocks: rows.length ? [{ type: "leaderboard", metricLabel: "Open", rows: rows.map(([label, value]) => ({ label, value, max: 10 })) }] : [],
  },
});

describe("assistant replies", () => {
  it("folds lookups into one quiet line instead of a chip per step", () => {
    render(<AssistantMessage {...props} live={false} message={message([
      { type: "step-start" }, lookup("getTasks"), lookup("resolveLocalTimes"), { type: "step-start" }, lookup("getHabitsForDate"), lookup("getTasks"), { type: "text", text: "Here you go." },
    ])} />);
    expect(screen.getByText("Checked tasks, today's habits")).toBeTruthy();
    expect(screen.getByText("Here you go.")).toBeTruthy();
    expect(toSegments([{ type: "tool-getTasks", state: "output-available" }, { type: "tool-readNote", state: "input-available" }] as MessagePart[])).toHaveLength(1);
  });

  it("folds a lookup away once Panda retells it, so nothing is shown twice", () => {
    const read = { type: "tool-readWorkspace", toolCallId: "r", state: "output-available", output: {} };
    const chart = { type: "tool-getWorkspaceAnalytics", toolCallId: "c", state: "output-available", output: {} };
    const kinds = (parts: unknown[]) => toSegments(parts as MessagePart[]).map((segment) => (segment.kind === "part" ? segment.part.type : `activity:${segment.parts.length}`));
    // Kept: Panda only comments on them.
    expect(kinds([chart, read, { type: "text", text: "You have **5** open tasks." }])).toEqual([chart.type, read.type, "text"]);
    // Kept until the visual has something to show.
    expect(kinds([chart, visual("streaming", [])])).toEqual([chart.type, "data-visual-report"]);
    expect(kinds([chart, read, visual("streaming", [["Garden", 7]])])).toEqual(["activity:2", "data-visual-report"]);
    // A written list replaces the raw records but not a chart.
    const list = { type: "text", text: "Overdue:\n\n- Buy groceries\n- Call the plumber" };
    expect(kinds([chart, read, list])).toEqual([chart.type, "activity:1", "text"]);
    expect(kinds([read, { type: "text", text: "| Task | Due |\n|---|---|\n| A | B |" }])).toEqual(["activity:1", "text"]);
    expect(kinds([read, { type: "data-sandboxed-ui", data: { status: "blocked" } }])).toEqual([read.type, "data-sandboxed-ui"]);
  });

  it("names the running step while live and stays honest when it was stopped", () => {
    const running = message([lookup("getTasks"), lookup("readNote", "input-available")]);
    const { rerender } = render(<AssistantMessage {...props} live message={running} />);
    expect(screen.getByRole("status").textContent).toBe("Reading the note…");
    rerender(<AssistantMessage {...props} live={false} message={message([lookup("readNote", "input-available")], "a2")} />);
    expect(screen.getByText("A step didn’t finish")).toBeTruthy();
  });

  it("draws a visual in place as rows arrive and removes the placeholder at the end", async () => {
    const { rerender } = render(<AssistantMessage {...props} live message={message([{ type: "text", text: "Garden leads." }, visual("streaming", [])])} />);
    await waitFor(() => expect(screen.getByRole("article", { name: "Open tasks by project" })).toBeTruthy());
    const article = screen.getByRole("article");
    expect(article.getAttribute("aria-busy")).toBe("true");
    rerender(<AssistantMessage {...props} live message={message([{ type: "text", text: "Garden leads." }, visual("streaming", [["Garden", 7]])])} />);
    expect(screen.getByText("Garden")).toBeTruthy();
    rerender(<AssistantMessage {...props} live message={message([{ type: "text", text: "Garden leads." }, visual("complete", [["Garden", 7], ["Launch", 5]])])} />);
    expect(screen.getByRole("article")).toBe(article);
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(article.getAttribute("aria-busy")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("keeps what was drawn when the reply is stopped halfway", async () => {
    render(<AssistantMessage {...props} live={false} message={message([visual("streaming", [["Garden", 7]])])} />);
    await waitFor(() => expect(screen.getByText("Garden")).toBeTruthy());
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("drops 'ready for review' wording once the change has been applied", () => {
    const proposal = {
      proposalId: "p1", threadId: "t1", proposalType: "project.create", summary: "Create project Garden", status: "pending",
      expiresAtMs: Date.now() + 60_000, payload: { proposalType: "project.create", name: "Garden" },
    };
    const parts = [
      { type: "tool-proposeProjectChange", toolCallId: "c1", state: "output-available", input: {}, output: proposal },
      { type: "text", text: "Your project **Garden** is ready for your review." },
    ];
    const { rerender } = render(<AssistantMessage {...props} live={false} message={message(parts)} />);
    expect(screen.getByText(/ready for your review/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Reject" })).toBeTruthy();
    const applied = { p1: { status: "executed" as const, actionLogId: "log1", summary: "Created project Garden", createdEntityUrl: null, error: null } };
    rerender(<AssistantMessage {...props} live={false} proposalStates={applied} message={message(parts)} />);
    expect(screen.queryByText(/ready for your review/)).toBeNull();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("knows when something is already visibly arriving", () => {
    expect(isVisiblyWorking(message([{ type: "text", text: "Hi", state: "streaming" }]))).toBe(true);
    expect(isVisiblyWorking(message([{ type: "text", text: "Hi", state: "done" }]))).toBe(false);
    expect(isVisiblyWorking(message([visual("streaming", [])]))).toBe(true);
    expect(isVisiblyWorking(message([lookup("getTasks", "input-available")]))).toBe(true);
    expect(isVisiblyWorking(message([lookup("getTasks")]))).toBe(false);
    expect(isVisiblyWorking(undefined)).toBe(false);
  });
});

describe("live widget preview", () => {
  const NONCE = "abc123";

  it("refuses every script the model wrote while the widget is unfinished", () => {
    const csp = buildPreviewCsp(NONCE);
    expect(csp).toContain(`script-src 'nonce-${NONCE}'`);
    expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
    expect(csp).toContain("connect-src 'none'");
    expect(csp).toContain("form-action 'none'");
    const doc = buildPreviewSrcDoc({ hostOrigin: "http://localhost:3000", nonce: NONCE });
    expect(doc.match(/<script/g)).toHaveLength(1);
    expect(doc).toContain(`<script nonce="${NONCE}">`);
    expect(doc.indexOf("Content-Security-Policy")).toBeLessThan(doc.indexOf("<script"));
  });

  it("streams markup into one sandboxed, non-interactive frame, then swaps in the finished widget", () => {
    const streaming = (html: string) => ({ kind: "workspace.sandboxed_ui" as const, status: "streaming" as const, title: "Pace", css: "p{margin:0}", html });
    const { rerender } = render(<StreamedWidget widget={streaming("<p>1")} />);
    const frame = screen.getByTitle("Pace (building)") as HTMLIFrameElement;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.className).toContain("pointer-events-none");
    expect(frame.getAttribute("srcdoc")).not.toContain("<p>1");
    const post = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {});
    const send = (data: unknown) => act(() => { window.dispatchEvent(new MessageEvent("message", { data, origin: "null", source: frame.contentWindow })); });
    send({ type: "panda:ready" });
    expect(post).toHaveBeenLastCalledWith({ type: "panda:preview", html: "<p>1", css: "p{margin:0}" }, "*");
    rerender(<StreamedWidget widget={streaming("<p>1</p><p>2</p>")} />);
    expect(screen.getByTitle("Pace (building)")).toBe(frame);
    expect(post).toHaveBeenLastCalledWith({ type: "panda:preview", html: "<p>1</p><p>2</p>", css: "p{margin:0}" }, "*");
    send({ type: "panda:resize", height: 260 });
    rerender(<StreamedWidget widget={{ kind: "workspace.sandboxed_ui", status: "complete", title: "Pace", initialHeight: 320, css: "", html: "<p>1</p>", jsFunctions: "", jsExpressions: [] }} />);
    expect((screen.getByTitle("Pace") as HTMLIFrameElement).style.height).toBe("260px");
  });

  it("keeps a running widget in place when its message re-renders", () => {
    const complete = () => ({ kind: "workspace.sandboxed_ui" as const, status: "complete" as const, title: "Pace", initialHeight: 320, css: "", html: "<p>1</p>", jsFunctions: "let a=1", jsExpressions: [] });
    const { rerender } = render(<StreamedWidget widget={complete()} disabled />);
    const frame = screen.getByTitle("Pace");
    const source = frame.getAttribute("srcdoc");
    rerender(<StreamedWidget widget={complete()} />);
    expect(screen.getByTitle("Pace")).toBe(frame);
    expect(frame.getAttribute("srcdoc")).toBe(source);
  });

  it("explains a refused widget without rendering a frame", () => {
    render(<StreamedWidget widget={{ kind: "workspace.sandboxed_ui", status: "blocked", title: "Bad", message: "This view was refused because it tried to make network requests." }} />);
    expect(screen.getByRole("alert").textContent).toMatch(/make network requests/);
    expect(document.querySelector("iframe")).toBeNull();
    expect(parseSandboxMessage({ type: "panda:preview", html: "x", css: "" })).toBeNull();
  });
});
