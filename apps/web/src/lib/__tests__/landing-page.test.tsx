// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DayWithFolio } from "@/components/landing/day-with-folio";
import { features } from "@/components/landing/feature-art";
import { FolioLanding, questions } from "@/components/landing/folio-landing";
import { PandaShowcase, PROGRESS_HABITS, PROGRESS_WEEKS } from "@/components/landing/panda-showcase";

vi.mock("@/components/landing/landing-3d-client", () => ({
  HeroSpatial3DCanvas: () => null,
  BlueprintSpatial3DOrbit: () => null,
}));
vi.mock("@/components/theme-toggle", () => ({ ThemeToggle: () => null }));

const stubMotion = (reduce: boolean) =>
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduce && query.includes("reduce"), media: query, addEventListener() {}, removeEventListener() {},
  }));

beforeEach(() => stubMotion(true));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("landing page", () => {
  const page = (props = { emailPasswordEnabled: true, googleEnabled: false }) => render(<FolioLanding {...props} />).container;

  it("only links to sections that exist, and every section names itself", () => {
    const root = page();
    const targets = [...root.querySelectorAll('a[href^="#"]')].map((link) => link.getAttribute("href")!.slice(1));
    expect(targets.length).toBeGreaterThan(10);
    for (const id of targets) expect(root.querySelector(`#${id}`), `#${id}`).toBeTruthy();
    for (const section of root.querySelectorAll("section[id]")) {
      const label = section.getAttribute("aria-labelledby");
      expect(label && root.querySelector(`#${label}`)?.textContent, section.id).toBeTruthy();
    }
    const ids = [...root.querySelectorAll("[id]")].map((element) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("has one main heading and never skips a level", () => {
    const levels = [...page().querySelectorAll("h1, h2, h3, h4")].map((heading) => Number(heading.tagName[1]));
    expect(levels.filter((level) => level === 1)).toHaveLength(1);
    expect(levels[0]).toBe(1);
    levels.reduce((previous, level) => { expect(level - previous).toBeLessThanOrEqual(1); return level; });
  });

  it("sends people to the right place for the sign-in methods that are switched on", () => {
    const starts = (root: HTMLElement) => [...root.querySelectorAll("a")].filter((link) => /Create your workspace|Open Folio/.test(link.textContent ?? "")).map((link) => link.getAttribute("href"));
    expect(starts(page())).toEqual(["/register", "/register"]);
    cleanup();
    expect(starts(page({ emailPasswordEnabled: false, googleEnabled: false }))).toEqual(["/login", "/login"]);
    cleanup();
    const google = page({ emailPasswordEnabled: false, googleEnabled: true });
    expect([...google.querySelectorAll("button")].filter((button) => /Google/i.test(button.textContent ?? ""))).toHaveLength(2);
    expect(google.querySelector('a[href="/register"]')).toBeNull();
  });

  it("speaks plainly", () => {
    const text = page().textContent ?? "";
    expect(text).not.toMatch(/agentic|atomic|ACID|transaction|mutation|Secret Scanner|\b20\d\d-\d\d-\d\d\b/i);
  });

  it("answers each question once and fills every row of the feature grid", () => {
    page();
    for (const { question, answer } of questions) {
      expect(screen.getAllByText(question)).toHaveLength(1);
      expect(screen.getByText(answer)).toBeTruthy();
    }
    const cells = features.reduce((sum, feature) => sum + ("wide" in feature && feature.wide ? 2 : 1), 0);
    expect(cells % 4).toBe(0);
    expect(features.length % 2).toBe(0);
  });

  it("uses only colours and sizes that are defined", () => {
    const css = readFileSync("src/components/landing/landing.module.css", "utf8");
    const defined = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((match) => match[1]));
    // Set by the font loader or inline on the element.
    for (const name of ["--font-geist-sans", "--font-geist-mono", "--reveal-delay", "--row-i", "--share", "--wi"]) defined.add(name);
    const used = new Set([...css.matchAll(/var\((--[a-z0-9-]+)/g)].map((match) => match[1]));
    expect([...used].filter((name) => !defined.has(name))).toEqual([]);
  });
});

describe("Panda demo", () => {
  const ask = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));

  it("shows figures that add up", () => {
    const weekly = PROGRESS_WEEKS.reduce((sum, value) => sum + value, 0);
    expect(PROGRESS_HABITS.reduce((sum, { done }) => sum + done, 0)).toBe(weekly);
    render(<PandaShowcase />);
    expect(screen.getByText(`${Math.round((weekly / 84) * 100)}%`, { selector: "strong" })).toBeTruthy();
    ask(/^Week 1, 71 percent$/);
    expect(screen.getByText("Week 1: 15 of 21")).toBeTruthy();
  });

  it("asks first in Review Mode, then saves and can undo", () => {
    render(<PandaShowcase />);
    ask(/Log my habits/);
    expect(screen.getByText("Nothing is saved yet")).toBeTruthy();
    fireEvent.click(within(screen.getByRole("group", { name: "Status for Wake up at 5 am" })).getByText("Skipped"));
    ask(/^Log both$/);
    expect(screen.getByText("Saved to your workspace")).toBeTruthy();
    expect(screen.getByText("Skipped")).toBeTruthy();
    ask(/^Undo$/);
    expect(screen.getByText("Nothing is saved yet")).toBeTruthy();
  });

  it("acts straight away in Auto Mode and keeps undo at hand", () => {
    render(<PandaShowcase />);
    ask(/Plan several things/);
    ask(/^Auto Mode$/);
    expect(screen.getByText(/I added 3 items/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("applies only the parts of a plan that stay ticked", () => {
    render(<PandaShowcase />);
    ask(/Plan several things/);
    fireEvent.click(screen.getByRole("checkbox", { name: /Tomorrow morning/ }));
    ask(/^Approve 2 items$/);
    expect(screen.queryByText("Tomorrow morning")).toBeNull();
    expect(screen.getByText("Ship release notes")).toBeTruthy();
  });

  it("lets people play with the what-if tool", () => {
    render(<PandaShowcase />);
    ask(/Try a what-if/);
    fireEvent.change(screen.getByRole("slider", { name: /Tasks a day/ }), { target: { value: "5" } });
    expect(screen.getByText("3 days")).toBeTruthy();
    fireEvent.change(screen.getByRole("slider"), { target: { value: "1" } });
    expect(screen.getByText("12 days")).toBeTruthy();
  });

  it("writes the reply first and draws the tool after it, unless motion is reduced", () => {
    stubMotion(false);
    vi.useFakeTimers();
    render(<PandaShowcase />);
    expect(screen.getByText("Check-ins kept each week")).toBeTruthy();
    ask(/Try a what-if/);
    act(() => { vi.advanceTimersByTime(120); });
    expect(screen.queryByRole("slider")).toBeNull();
    // Sighted users see it being written; screen readers get the whole sentence once.
    expect(screen.getByText(/^You have/, { selector: "[aria-hidden]" })).toBeTruthy();
    expect(screen.getByText(/Move the slider to see/).getAttribute("aria-live")).toBe("polite");
    act(() => { vi.advanceTimersByTime(2_000); });
    expect(screen.getByRole("slider")).toBeTruthy();
  });
});

describe("a day with Folio", () => {
  const pick = (name: RegExp) => fireEvent.click(screen.getByRole("radio", { name }));

  it("handles a reminder from the notification", () => {
    render(<DayWithFolio />);
    fireEvent.click(screen.getByRole("button", { name: "Snooze 15 min" }));
    expect(screen.getByText("Snoozed until 14:15")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    fireEvent.click(screen.getByRole("button", { name: "Mark done" }));
    expect(screen.getByText("Marked done")).toBeTruthy();
  });

  it("stays quiet when everything is done, and overnight", () => {
    render(<DayWithFolio />);
    pick(/One nudge/);
    expect(screen.getByText("Evening walk is still open")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "I finished everything today" }));
    expect(screen.queryByText("Evening walk is still open")).toBeNull();
    expect(screen.getByText(/no nudge today/)).toBeTruthy();
    pick(/Quiet until morning/);
    expect(screen.getByText("No nudges until 07:00")).toBeTruthy();
  });

  it("promises only what the nudge rules do", async () => {
    const { NUDGE_QUIET_START_HOUR, NUDGE_QUIET_END_HOUR } = await import("@repo/core/domain/nudge-engine");
    expect([NUDGE_QUIET_START_HOUR, NUDGE_QUIET_END_HOUR]).toEqual([22, 7]);
  });
});
