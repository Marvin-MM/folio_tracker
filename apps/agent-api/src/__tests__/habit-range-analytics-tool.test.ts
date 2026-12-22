import { materializeStreamedUi } from "../domain/policies/streamed-ui-policy";
import { createTurnEvidence } from "../domain/policies/turn-evidence";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { habitLogs, habits, users } from "@repo/db/schema";
import type { HabitAnalyticsRangeResult, VisualReportResult } from "@repo/contracts";
import { REGISTERED_AGENT_TOOL_NAMES, summarizeHabitRangeForModel } from "../adapters/outbound/workspace/tool-factory";
import { isHabitRangeAnalyticsQuestion, selectToolsForTurn } from "../domain/policies/prompt-policy";
import { createPandaHarness, execTool } from "./helpers/panda-harness";

const YEAR = 2025;
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const dateKey = (month: number, day: number) => `${YEAR}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
const pct = (done: number, total: number) => Math.round((done / total) * 1000) / 10;

describe("getHabitAnalyticsRange — full-year analytics over >25 habit rows with duplicates", () => {
  const harness = createPandaHarness();
  const userId = "habit-year-user";
  let result: HabitAnalyticsRangeResult;

  beforeAll(async () => {
    await harness.migrate();
    await harness.db.insert(users).values({ id: userId, name: "Habit Year", email: "year@example.com", emailVerified: true, timezone: "UTC" });

    const rows: Array<typeof habits.$inferInsert> = [];
    const logs: Array<typeof habitLogs.$inferInsert> = [];
    // 24 habits: "Habit NN" misses the first NN days of every month and is done on the rest.
    for (let index = 1; index <= 24; index++) {
      const id = `h-${index}`;
      rows.push({ id, userId, title: `Habit ${String(index).padStart(2, "0")}`, startDate: dateKey(1, 1), position: `a${index}` });
      MONTH_DAYS.forEach((days, monthIndex) => {
        for (let day = 1; day <= days; day++) {
          logs.push({ habitId: id, userId, dateKey: dateKey(monthIndex + 1, day), status: day <= index ? "missed" : "done" });
        }
      });
    }
    // Duplicate monthly copies: archived "Exercise" (Jan–Jun, every day) + active "exercise " (Jul–Dec, odd days).
    rows.push({ id: "ex-a", userId, title: "Exercise", startDate: dateKey(1, 1), isArchived: true, position: "b1" });
    rows.push({ id: "ex-b", userId, title: "exercise ", startDate: dateKey(7, 1), position: "b2" });
    MONTH_DAYS.forEach((days, monthIndex) => {
      for (let day = 1; day <= days; day++) {
        if (monthIndex < 6) logs.push({ habitId: "ex-a", userId, dateKey: dateKey(monthIndex + 1, day), status: "done" });
        else logs.push({ habitId: "ex-b", userId, dateKey: dateKey(monthIndex + 1, day), status: day % 2 === 1 ? "done" : "missed" });
      }
    });
    // A perfect habit and a never-logged habit.
    rows.push({ id: "read", userId, title: "Read", startDate: dateKey(1, 1), position: "c1" });
    rows.push({ id: "hydrate", userId, title: "Hydrate", startDate: dateKey(1, 1), position: "c2" });
    MONTH_DAYS.forEach((days, monthIndex) => {
      for (let day = 1; day <= days; day++) logs.push({ habitId: "read", userId, dateKey: dateKey(monthIndex + 1, day), status: "done" });
    });

    await harness.db.insert(habits).values(rows);
    for (let offset = 0; offset < logs.length; offset += 500) {
      await harness.db.insert(habitLogs).values(logs.slice(offset, offset + 500));
    }

    const thread = await harness.threadRepo.createThread({ userId, title: "Year review" });
    const tools = harness.tools({ verifiedUserId: userId, threadId: thread.id, userText: "most consistent habit across 2025", approvalMode: "review" });
    result = await execTool<HabitAnalyticsRangeResult>(tools.getHabitAnalyticsRange, {
      startDate: `${YEAR}-01-01`, endDate: `${YEAR}-12-31`, groupDuplicatesByTitle: true, sortBy: "consistency_desc", includeArchived: true,
    });
  }, 60_000);
  afterAll(() => harness.close());

  it("counts every row with no 20-row cap and merges duplicate titles", () => {
    expect(result.kind).toBe("habit.analytics_range");
    expect(result.range).toMatchObject({ preset: "custom", startDate: "2025-01-01", endDate: "2025-12-31" });
    expect(result.totalHabitRows).toBe(28);
    expect(result.totalSeries).toBe(27);
    expect(result.duplicateRowsMerged).toBe(1);
    expect(result.series).toHaveLength(27);
    expect(result.monthlyTrend).toHaveLength(12);
  });

  it("returns exact completed / missed / streak numbers per habit", () => {
    const habit24 = result.series.find(({ title }) => title === "Habit 24")!;
    expect(habit24).toMatchObject({ completedDays: 365 - 24 * 12, missedDays: 24 * 12, skippedDays: 0, unloggedDays: 0, scheduledElapsedDays: 365 });
    expect(habit24.completionRatePct).toBe(pct(365 - 288, 365));
    expect(habit24.bestStreak).toBe(31 - 24);

    const exercise = result.series.find(({ memberHabitIds }) => memberHabitIds.length === 2)!;
    expect(exercise.title).toBe("Exercise");
    expect(exercise.memberHabitIds.sort()).toEqual(["ex-a", "ex-b"]);
    expect(exercise.completedDays).toBe(181 + 94);
    expect(exercise.missedDays).toBe(90);
    expect(exercise.completionRatePct).toBe(pct(275, 365));
    expect(exercise.bestStreak).toBe(182);

    const hydrate = result.series.find(({ title }) => title === "Hydrate")!;
    expect(hydrate).toMatchObject({ completedDays: 0, unloggedDays: 365, completionRatePct: 0 });
  });

  it("names the best and worst habit and month with exact values", () => {
    expect(result.best).toMatchObject({ title: "Read", ratePct: 100 });
    expect(result.worst).toMatchObject({ title: "Hydrate", ratePct: 0 });
    expect(result.series[0]!.title).toBe("Read");
    expect(result.series.at(-1)!.title).toBe("Hydrate");
    expect(result.totalCompletedDays).toBe(
      Array.from({ length: 24 }, (_, i) => 365 - (i + 1) * 12).reduce((a, b) => a + b, 0) + 275 + 365,
    );
  });

  it("gives the model a compact digest with the same exact numbers", () => {
    const digest = summarizeHabitRangeForModel(result);
    expect(digest).toContain(`Exercise | ${pct(275, 365)} | 275 | 90`);
    expect(digest).toContain("Most consistent: Read 100%");
    expect(digest).toContain("Least consistent: Hydrate 0%");
    expect(digest).toContain("27 habits from 28 habit rows (1 duplicate row merged by title)");
    expect(digest).toContain(`= ${result.totalCompletedDays} of ${27 * 365} scheduled days done`);
    expect(digest).not.toMatch(/tool|function|schema/i);
  });

  it("habit lookups list all habits instead of stopping at 20", async () => {
    const thread = await harness.threadRepo.createThread({ userId, title: "Lookup" });
    const tools = harness.tools({ verifiedUserId: userId, threadId: thread.id, userText: "find my habits", approvalMode: "review" });
    expect(await execTool<unknown[]>(tools.findWritableHabits, { includeArchived: false })).toHaveLength(27);
    expect(await execTool<unknown[]>(tools.findWritableHabits, { includeArchived: true })).toHaveLength(28);
  });

  it("snaps a mis-typed leaderboard value back to the verified rate (zero hallucinated numbers)", async () => {
    const thread = await harness.threadRepo.createThread({ userId, title: "Visual" });
    const evidence = createTurnEvidence();
    const tools = harness.tools({ verifiedUserId: userId, threadId: thread.id, userText: "chart my habit consistency", approvalMode: "review", evidence });
    const output = await execTool(tools.getHabitAnalyticsRange, { startDate: "2025-01-01", endDate: "2025-12-31" });
    const visual = materializeStreamedUi([
      { type: "tool-getHabitAnalyticsRange", state: "output-available", output },
      { type: "text", text: '```visual Consistency\n{"type":"leaderboard","metricLabel":"Consistency","unit":"%","rows":[{"label":"Exercise","value":80,"displayValue":"80%","tone":"done"}]}\n```' },
    ], evidence).at(-1)!.data as VisualReportResult;
    const row = (visual.blocks[0] as Extract<VisualReportResult["blocks"][number], { type: "leaderboard" }>).rows[0]!;
    expect(row.value).toBe(pct(275, 365));
    expect(row.displayValue).toBe(`${pct(275, 365)}%`);
  });

  it("routes yearly habit questions to range analytics and never hides it behind change proposals", () => {
    const tools = Object.fromEntries(REGISTERED_AGENT_TOOL_NAMES.map((name) => [name, {}]));
    for (const prompt of ["worst habit across the year", "most consistent habit across the year", "Chart my monthly habit consistency across the year", "Which habit has my longest streak this year?"]) {
      expect(isHabitRangeAnalyticsQuestion(prompt), prompt).toBe(true);
      const selected = Object.keys(selectToolsForTurn(tools, prompt));
      expect(selected, prompt).toContain("getHabitAnalyticsRange");
      expect(selected.filter((name) => name.startsWith("propose")), prompt).toEqual([]);
    }
    expect(isHabitRangeAnalyticsQuestion("Today I woke up at 5am and finished Exercise")).toBe(false);
    expect(Object.keys(selectToolsForTurn(tools, "Today I woke up at 5am and finished Exercise"))).toContain("proposeHabitCheckIn");
  });
});
