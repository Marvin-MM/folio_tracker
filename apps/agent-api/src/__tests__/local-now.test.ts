import { describe, expect, it } from "vitest";
import { buildDynamicPromptSuffix } from "../domain/policies/prompt-policy";

const sessionContext = (nowIso: string, userTimezone: string) =>
  buildDynamicPromptSuffix({ nowIso, userTimezone }).split("\n").slice(0, 4).join("\n");

describe("the date Panda is told", () => {
  it("uses the user's calendar day just after their midnight, while UTC is still on yesterday", () => {
    const context = sessionContext("2026-12-22T21:23:00.000Z", "Africa/Kampala");
    expect(context).toContain("Wednesday 2026-12-23, 00:23");
    expect(context).toContain("tomorrow = Thursday 2026-12-24");
    expect(context).not.toContain("2026-12-22");
  });

  it("uses the user's calendar day in the evening, while UTC is already on tomorrow", () => {
    const context = sessionContext("2026-07-04T02:30:00.000Z", "America/Los_Angeles");
    expect(context).toContain("Friday 2026-07-03, 19:30");
    expect(context).toContain("tomorrow = Saturday 2026-07-04");
  });

  it("names the coming week so weekdays resolve to the right dates, across a clock change", () => {
    // Clocks go back in New York on 1 November 2026, making that day 25 hours long.
    const context = sessionContext("2026-10-31T16:00:00.000Z", "America/New_York");
    expect(context).toContain("tomorrow = Sunday 2026-11-01");
    for (const day of ["Monday 2026-11-02", "Tuesday 2026-11-03", "Friday 2026-11-06"]) expect(context).toContain(day);
  });

  it("falls back to UTC for an unknown timezone instead of failing the turn", () => {
    expect(sessionContext("2026-12-22T21:23:00.000Z", "Not/AZone")).toContain("Tuesday 2026-12-22, 21:23 (UTC)");
  });
});
