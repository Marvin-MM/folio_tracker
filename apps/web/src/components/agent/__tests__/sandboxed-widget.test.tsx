// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HabitAnalyticsRangeResultSchema, SandboxedUiResultSchema } from "@repo/contracts";
import { SandboxedIntelligentWidget } from "../cards/sandboxed-intelligent-widget";
import { habitRangeToVisualReport } from "../habit-range-visual";
import {
  LIGHT_THEME,
  SANDBOX_CSP,
  SANDBOX_IFRAME_SANDBOX,
  buildSandboxedSrcDoc,
  clampWidgetHeight,
  parseSandboxMessage,
  sanitizeThemeVars,
} from "../sandboxed-ui";

afterEach(cleanup);

const widget = SandboxedUiResultSchema.parse({
  kind: "workspace.sandboxed_ui",
  title: "Habit pace calculator",
  initialHeight: 300,
  css: ".big{font-size:20px}",
  html: '<p class="big" id="out">0</p><button id="ask">Ask</button>',
  jsFunctions: "function render(){document.getElementById('out').textContent='1.6 per day';}",
  jsExpressions: ["render();", "document.getElementById('ask').onclick=function(){sendPrompt('Plan my week');};"],
});

/** Dispatches a message as if it came from the widget's opaque-origin frame. */
function postFromFrame(frame: HTMLIFrameElement, data: unknown, origin = "null") {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin, source: frame.contentWindow }));
  });
}

describe("SandboxedIntelligentWidget isolation", () => {
  it("renders an allow-scripts-only iframe (never same-origin, top-navigation, forms, or popups)", () => {
    render(<SandboxedIntelligentWidget widget={widget} onSendPrompt={() => {}} />);
    const frame = screen.getByTitle("Habit pace calculator") as HTMLIFrameElement;
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(SANDBOX_IFRAME_SANDBOX).toBe("allow-scripts");
    for (const token of ["allow-same-origin", "allow-top-navigation", "allow-forms", "allow-popups", "allow-modals"]) {
      expect(frame.getAttribute("sandbox")).not.toContain(token);
    }
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(frame.getAttribute("src")).toBeNull();
  });

  it("injects a strict CSP first in the document with connect-src 'none'", () => {
    const doc = buildSandboxedSrcDoc(widget, { hostOrigin: "http://localhost:3000" });
    expect(SANDBOX_CSP).toContain("default-src 'none'");
    expect(SANDBOX_CSP).toContain("script-src 'unsafe-inline'");
    expect(SANDBOX_CSP).toContain("style-src 'unsafe-inline'");
    expect(SANDBOX_CSP).toContain("img-src data:");
    expect(SANDBOX_CSP).toContain("connect-src 'none'");
    expect(SANDBOX_CSP).toContain("form-action 'none'");
    expect(SANDBOX_CSP).not.toMatch(/unsafe-eval|https?:|\*/);
    const cspIndex = doc.indexOf('http-equiv="Content-Security-Policy"');
    expect(cspIndex).toBeGreaterThan(0);
    expect(cspIndex).toBeLessThan(doc.indexOf("<script"));
    expect(doc).toContain(`content="${SANDBOX_CSP}"`);
  });

  it("keeps generated code inside its own script/style blocks", () => {
    const doc = buildSandboxedSrcDoc(
      { ...widget, css: "</style><script>alert(1)</script>", jsFunctions: "var s='</script><img src=x>';" },
      { hostOrigin: "http://localhost:3000" },
    );
    expect(doc).not.toContain("</style><script>alert(1)");
    expect(doc).toContain("<\\/style>");
    expect(doc).toContain("'<\\/script><img src=x>'");
  });

  it("auto-sizes from the content and exposes --muted as a readable text color", () => {
    const doc = buildSandboxedSrcDoc(widget, { hostOrigin: "http://localhost:3000" });
    // <html> is always viewport-sized inside an iframe; the body is what grows.
    expect(doc).toContain("observe(document.body)");
    expect(doc).not.toContain("observe(document.documentElement)");
    expect(LIGHT_THEME["--muted"]).toBe(LIGHT_THEME["--muted-fg"]);
    expect(LIGHT_THEME["--surface"]).toBe("#F2F0EC");
  });

  it("only lets theme values that are colors into the sandbox", () => {
    const vars = sanitizeThemeVars({ "--bg": "#111110", "--fg": "red;}</style><script>x()</script>", scheme: "dark" });
    expect(vars["--bg"]).toBe("#111110");
    expect(vars["--fg"]).toBe("#171614");
    expect(vars.scheme).toBe("dark");
  });

  it("blocks widgets that try to reach the network before rendering any iframe", () => {
    render(<SandboxedIntelligentWidget widget={{ ...widget, jsFunctions: "fetch('/api/agent/threads')" }} />);
    expect(screen.getByRole("alert").textContent).toMatch(/make network requests/);
    expect(document.querySelector("iframe")).toBeNull();
  });
});

describe("SandboxedIntelligentWidget postMessage bridge", () => {
  it("accepts ONLY {type:'sendPrompt', text≤300} plus host telemetry", () => {
    expect(parseSandboxMessage({ type: "sendPrompt", text: "Plan my week" })).toEqual({ kind: "prompt", text: "Plan my week" });
    expect(parseSandboxMessage({ type: "panda:resize", height: 420 })).toEqual({ kind: "resize", height: 420 });
    for (const bad of [
      null,
      "sendPrompt",
      { type: "sendPrompt" },
      { type: "sendPrompt", text: "" },
      { type: "sendPrompt", text: "x".repeat(301) },
      { type: "sendPrompt", text: "hi", autoSend: true },
      { type: "approveProposal", proposalId: "p1" },
      { type: "navigate", url: "/settings" },
      { type: "panda:resize", height: "9999" },
      { type: "panda:resize", height: 10, extra: 1 },
    ]) {
      expect(parseSandboxMessage(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(clampWidgetHeight(5)).toBe(120);
    expect(clampWidgetHeight(99_999)).toBe(900);
  });

  it("surfaces a prompt only as a chip and sends it only after the user clicks", () => {
    const onSendPrompt = vi.fn();
    render(<SandboxedIntelligentWidget widget={widget} onSendPrompt={onSendPrompt} />);
    const frame = screen.getByTitle("Habit pace calculator") as HTMLIFrameElement;

    postFromFrame(frame, { type: "sendPrompt", text: "Plan my remaining habit days" });
    expect(onSendPrompt).not.toHaveBeenCalled();
    expect(screen.getByTestId("sandbox-prompt-chip").textContent).toContain("Plan my remaining habit days");

    fireEvent.click(screen.getByRole("button", { name: "Ask Panda" }));
    expect(onSendPrompt).toHaveBeenCalledWith("Plan my remaining habit days");
    expect(screen.queryByTestId("sandbox-prompt-chip")).toBeNull();
  });

  it("ignores messages from other windows, real origins, or with bad payloads", () => {
    const onSendPrompt = vi.fn();
    render(<SandboxedIntelligentWidget widget={widget} onSendPrompt={onSendPrompt} />);
    const frame = screen.getByTitle("Habit pace calculator") as HTMLIFrameElement;

    act(() => {
      window.dispatchEvent(new MessageEvent("message", { data: { type: "sendPrompt", text: "spoofed" }, origin: "null", source: window }));
    });
    postFromFrame(frame, { type: "sendPrompt", text: "wrong origin" }, "https://evil.example");
    postFromFrame(frame, { type: "sendPrompt", text: "y".repeat(400) });
    postFromFrame(frame, { type: "approveProposal", proposalId: "p1" });
    expect(screen.queryByTestId("sandbox-prompt-chip")).toBeNull();
    expect(onSendPrompt).not.toHaveBeenCalled();
  });

  it("resizes from telemetry and shows an error fallback with reload", () => {
    render(<SandboxedIntelligentWidget widget={widget} />);
    const frame = screen.getByTitle("Habit pace calculator") as HTMLIFrameElement;
    postFromFrame(frame, { type: "panda:resize", height: 512 });
    expect(frame.style.height).toBe("512px");
    postFromFrame(frame, { type: "panda:error", message: "render is not defined" });
    expect(screen.getByRole("alert").textContent).toContain("render is not defined");
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("Habit range card mapping", () => {
  it("maps the server result to a leaderboard and monthly chart without changing numbers", () => {
    const result = HabitAnalyticsRangeResultSchema.parse({
      kind: "habit.analytics_range", timezone: "UTC",
      range: { preset: "year_to_date", startDate: "2026-01-01", endDate: "2026-12-20", label: "2026 so far" },
      todayDateKey: "2026-12-20", grouping: "series", sortBy: "consistency_asc", habitQuery: null,
      totalHabitRows: 33, totalSeries: 2, duplicateRowsMerged: 1, minEligibleDays: 14,
      averageHabitRatePct: 53.7, weightedRatePct: 53.1, totalCompletedDays: 400, totalMissedDays: 120,
      best: { title: "Exercise", ratePct: 87.4, tiedTitles: [] }, worst: { title: "Chores", ratePct: 16.6, tiedTitles: [] },
      sustainedMinMonths: 9, bestSustained: { title: "Exercise", ratePct: 87.4, tiedTitles: [] }, worstSustained: { title: "Chores", ratePct: 16.6, tiedTitles: [] },
      bestMonth: { monthKey: "2026-02", label: "Feb", ratePct: 66.4, achievedUnits: 10, targetUnits: 15 },
      worstMonth: { monthKey: "2026-12", label: "Dec", ratePct: 22.6, achievedUnits: 2, targetUnits: 9 },
      monthlyTrend: [
        { monthKey: "2026-01", label: "Jan", ratePct: 62.4, achievedUnits: 1, targetUnits: 2 },
        { monthKey: "2026-02", label: "Feb", ratePct: 66.4, achievedUnits: 1, targetUnits: 2 },
        { monthKey: "2026-03", label: "Mar", ratePct: null, achievedUnits: 0, targetUnits: 0 },
      ],
      series: [
        { seriesId: "s1", title: "Chores", memberHabitIds: ["c"], memberTitles: ["Chores"], isArchived: false, cadenceType: "daily", activeMonths: 12, completedDays: 50, missedDays: 200, skippedDays: 3, unloggedDays: 48, scheduledElapsedDays: 301, achievedUnits: 50, targetUnits: 301, completionRatePct: 16.6, currentStreak: 0, bestStreak: 4, streakUnit: "days", eligibleForRanking: true, monthly: [] },
        { seriesId: "series:e", title: "Exercise", memberHabitIds: ["e1", "e2"], memberTitles: ["Exercise", "exercise "], isArchived: false, cadenceType: "daily", activeMonths: 12, completedDays: 300, missedDays: 40, skippedDays: 0, unloggedDays: 3, scheduledElapsedDays: 343, achievedUnits: 300, targetUnits: 343, completionRatePct: 87.4, currentStreak: 6, bestStreak: 41, streakUnit: "days", eligibleForRanking: true, monthly: [{ monthKey: "2026-01", label: "Jan", ratePct: 90, achievedUnits: 1, targetUnits: 1 }, { monthKey: "2026-02", label: "Feb", ratePct: 85, achievedUnits: 1, targetUnits: 1 }] },
      ],
    });
    const report = habitRangeToVisualReport(result);
    const leaderboard = report.blocks.find((block) => block.type === "leaderboard");
    expect(leaderboard && leaderboard.type === "leaderboard" ? leaderboard.rows.map((row) => [row.label, row.value, row.displayValue]) : null)
      .toEqual([["Chores", 16.6, "16.6%"], ["Exercise", 87.4, "87.4%"]]);
    expect(leaderboard?.type === "leaderboard" && leaderboard.title).toBe("Least consistent first");
    const exerciseRow = leaderboard?.type === "leaderboard" ? leaderboard.rows[1] : undefined;
    expect(exerciseRow?.badges).toContain("2 rows merged");
    expect(exerciseRow?.stats).toEqual(expect.arrayContaining([{ label: "Best streak", value: "41 days" }, { label: "Missed", value: "40 days" }]));
    const chart = report.blocks.find((block) => block.type === "line_chart");
    expect(chart?.type === "line_chart" ? chart.data : null).toEqual([{ month: "Jan", rate: 62.4 }, { month: "Feb", rate: 66.4 }, { month: "Mar" }]);
    const kpis = report.blocks[0];
    expect(kpis?.type === "kpi_strip" ? kpis.items.map((item) => [item.label, item.value]) : null).toEqual([
      ["Average consistency", "53.7%"], ["Days done", "400"], ["Most consistent", "87.4%"], ["Least consistent", "16.6%"],
    ]);
  });
});
