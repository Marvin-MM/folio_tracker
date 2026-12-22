import { describe, expect, it } from "vitest";
import { addDaysToDateKey, type AnalyticsHabitLogInput } from "../habit-analytics";
import {
  computeHabitRangeAnalytics,
  groupHabitSeries,
  resolveHabitAnalyticsRange,
  selectVisibleHabitIdsForMonth,
  type RangeHabitInput,
} from "../habit-range-analytics";

const YEAR = "2026";
const MONTHS = Array.from({ length: 12 }, (_, i) => `${YEAR}-${String(i + 1).padStart(2, "0")}`);
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function daily(id: string, title: string, isArchived = false): RangeHabitInput {
  return { id, title, cadenceType: "daily", scheduledDays: [], weeklyTargetCount: null, startDate: `${YEAR}-01-01`, isArchived };
}

/**
 * 26 ranked habits ("Habit 01".."Habit 26"): habit i misses the first i days of
 * every month and is done on every other day, so its yearly rate is exactly
 * (365 - 12i) / 365. Plus an "Exercise" series split across two monthly rows
 * (Jan–Jun archived row, Jul–Dec active row with different casing).
 */
function seedYear() {
  const habits: RangeHabitInput[] = [];
  const logs: AnalyticsHabitLogInput[] = [];
  const rosterByMonth = new Map<string, Set<string>>(MONTHS.map((month) => [month, new Set<string>()]));
  for (let i = 1; i <= 26; i++) {
    const id = `h${String(i).padStart(2, "0")}`;
    habits.push(daily(id, `Habit ${String(i).padStart(2, "0")}`));
    MONTHS.forEach((month, m) => {
      rosterByMonth.get(month)!.add(id);
      for (let day = 1; day <= DAYS_IN_MONTH[m]!; day++) {
        logs.push({ habitId: id, dateKey: `${month}-${String(day).padStart(2, "0")}`, status: day <= i ? "missed" : "done" });
      }
    });
  }
  habits.push(daily("ex-a", "Exercise", true), daily("ex-b", "exercise "));
  MONTHS.forEach((month, m) => {
    const id = m < 6 ? "ex-a" : "ex-b";
    rosterByMonth.get(month)!.add(id);
    for (let day = 1; day <= DAYS_IN_MONTH[m]!; day++) {
      const done = m < 6 || day % 2 === 1;
      logs.push({ habitId: id, dateKey: `${month}-${String(day).padStart(2, "0")}`, status: done ? "done" : "missed" });
    }
  });
  return { habits, logs, rosterByMonth };
}

const today = `${YEAR}-12-31`;
const yearRange = resolveHabitAnalyticsRange({ todayDateKey: today, preset: "year_to_date" });

describe("computeHabitRangeAnalytics — full-year leaderboard", () => {
  const { habits, logs, rosterByMonth } = seedYear();
  const result = computeHabitRangeAnalytics({
    habits, logs, rosterByMonth, hasAnyRoster: true, range: yearRange, todayDateKey: today, weekStartsOn: 1,
  });

  it("uses every habit row (28 > the old 20-row cap) and merges duplicate monthly rows into one series", () => {
    expect(result.totalHabitRows).toBe(28);
    expect(result.totalSeries).toBe(27);
    expect(result.duplicateRowsMerged).toBe(1);
    expect(result.series.map((entry) => entry.title)).toContain("Habit 26");
    const exercise = result.series.filter((entry) => entry.memberHabitIds.includes("ex-a") || entry.memberHabitIds.includes("ex-b"));
    expect(exercise).toHaveLength(1);
    expect(exercise[0]!.memberHabitIds).toEqual(["ex-a", "ex-b"]);
    expect(exercise[0]!.activeMonths).toBe(12);
  });

  it("returns the exact best and worst habits for the year", () => {
    expect(result.best).toEqual({ title: "Habit 01", ratePct: Math.round(((365 - 12) / 365) * 1000) / 10, tiedTitles: [] });
    expect(result.worst).toEqual({ title: "Habit 26", ratePct: Math.round(((365 - 312) / 365) * 1000) / 10, tiedTitles: [] });
    expect(result.bestSustained?.title).toBe("Habit 01");
    expect(result.worstSustained?.title).toBe("Habit 26");
  });

  it("reports exact per-habit counts, streaks and the merged series rate", () => {
    const h26 = result.series.find((entry) => entry.title === "Habit 26")!;
    expect(h26.completedDays).toBe(365 - 312);
    expect(h26.missedDays).toBe(312);
    expect(h26.unloggedDays).toBe(0);
    expect(h26.scheduledElapsedDays).toBe(365);
    const h01 = result.series.find((entry) => entry.title === "Habit 01")!;
    expect(h01.bestStreak).toBe(30);
    expect(h01.currentStreak).toBe(30);
    const exercise = result.series.find((entry) => entry.memberHabitIds.includes("ex-b"))!;
    // Jan–Jun every day (181) + Jul–Dec odd days (16+16+15+16+15+16 = 94) over 365 scheduled days.
    expect(exercise.achievedUnits).toBe(275);
    expect(exercise.targetUnits).toBe(365);
    expect(exercise.completionRatePct).toBe(Math.round((275 / 365) * 1000) / 10);
    expect(exercise.monthly).toHaveLength(12);
    expect(exercise.monthly[0]!.ratePct).toBe(100);
    expect(exercise.monthly[6]!.ratePct).toBe(Math.round((16 / 31) * 1000) / 10);
  });

  it("computes the page-parity monthly trend and best/worst month", () => {
    const jan = result.monthlyTrend[0]!;
    const janRates = Array.from({ length: 26 }, (_, i) => (31 - (i + 1)) / 31);
    const expectedJan = (janRates.reduce((sum, rate) => sum + rate, 0) + 1) / 27;
    expect(jan.ratePct).toBe(Math.round(expectedJan * 1000) / 10);
    expect(result.monthlyTrend).toHaveLength(12);
    expect(result.bestMonth?.monthKey).toBe("2026-01");
    expect(result.worstMonth?.monthKey).toBe("2026-02");
  });

  it("sorts ascending, by streak, and by missed days without truncating", () => {
    const asc = computeHabitRangeAnalytics({
      habits, logs, rosterByMonth, hasAnyRoster: true, range: yearRange, todayDateKey: today, weekStartsOn: 1, sortBy: "consistency_asc",
    });
    expect(asc.series[0]!.title).toBe("Habit 26");
    expect(asc.series).toHaveLength(27);
    const missed = computeHabitRangeAnalytics({
      habits, logs, rosterByMonth, hasAnyRoster: true, range: yearRange, todayDateKey: today, weekStartsOn: 1, sortBy: "missed_desc",
    });
    expect(missed.series[0]!.title).toBe("Habit 26");
    const streak = computeHabitRangeAnalytics({
      habits, logs, rosterByMonth, hasAnyRoster: true, range: yearRange, todayDateKey: today, weekStartsOn: 1, sortBy: "streak_desc",
    });
    expect(streak.series[0]!.bestStreak).toBeGreaterThanOrEqual(streak.series[1]!.bestStreak);
  });

  it("can keep duplicate rows separate and filter one habit's trend", () => {
    const ungrouped = computeHabitRangeAnalytics({
      habits, logs, rosterByMonth, hasAnyRoster: true, range: yearRange, todayDateKey: today, weekStartsOn: 1, groupDuplicatesByTitle: false,
    });
    expect(ungrouped.totalSeries).toBe(28);
    expect(ungrouped.series.find((entry) => entry.seriesId === "ex-a")?.completionRatePct).toBe(100);
    const exerciseOnly = computeHabitRangeAnalytics({
      habits, logs, rosterByMonth, hasAnyRoster: true, range: yearRange, todayDateKey: today, weekStartsOn: 1, habitQuery: "Exercise",
    });
    expect(exerciseOnly.series).toHaveLength(1);
    expect(exerciseOnly.series[0]!.monthly.map((point) => point.monthKey)).toEqual(MONTHS);
  });
});

describe("habit range helpers", () => {
  it("resolves presets against the local date", () => {
    expect(resolveHabitAnalyticsRange({ todayDateKey: "2026-12-20", preset: "year_to_date" }))
      .toMatchObject({ startDate: "2026-01-01", endDate: "2026-12-20" });
    expect(resolveHabitAnalyticsRange({ todayDateKey: "2026-03-10", preset: "last_month" }))
      .toMatchObject({ startDate: "2026-02-01", endDate: "2026-02-28" });
    expect(resolveHabitAnalyticsRange({ todayDateKey: "2026-12-20", preset: "last_90_days" }))
      .toMatchObject({ startDate: addDaysToDateKey("2026-12-20", -89), endDate: "2026-12-20" });
    expect(resolveHabitAnalyticsRange({ todayDateKey: "2026-12-20", preset: "last_year" }))
      .toMatchObject({ startDate: "2025-01-01", endDate: "2025-12-31" });
    expect(resolveHabitAnalyticsRange({ todayDateKey: "2026-12-20", startDate: "2026-02-01", endDate: "2027-05-01" }))
      .toMatchObject({ preset: "custom", startDate: "2026-02-01", endDate: "2026-12-20" });
  });

  it("matches the Habits page month visibility rule", () => {
    const habits = [{ id: "a", isArchived: false }, { id: "b", isArchived: true }, { id: "c", isArchived: false }];
    expect(selectVisibleHabitIdsForMonth({ habits, explicitRosterIds: new Set(["b"]), hasAnyRoster: true, habitIdsWithLogsInMonth: new Set(["a"]) }))
      .toEqual(new Set(["b"]));
    expect(selectVisibleHabitIdsForMonth({ habits, explicitRosterIds: new Set(), hasAnyRoster: true, habitIdsWithLogsInMonth: new Set(["c"]) }))
      .toEqual(new Set(["c"]));
    expect(selectVisibleHabitIdsForMonth({ habits, explicitRosterIds: new Set(), hasAnyRoster: false, habitIdsWithLogsInMonth: new Set(["b"]) }))
      .toEqual(new Set(["a", "b", "c"]));
    expect(selectVisibleHabitIdsForMonth({ habits, explicitRosterIds: new Set(), hasAnyRoster: false, habitIdsWithLogsInMonth: new Set() }))
      .toEqual(new Set(["a", "c"]));
  });

  it("groups only equivalent titles, never distinct habits", () => {
    const groups = groupHabitSeries([
      daily("1", "Journal"), daily("2", "journal"), daily("3", "Journal (Prompt)"),
      daily("4", "Hydrate (Full Black Bottle)"), daily("5", "Hydrate (Hot spices)"), daily("6", "Read"),
    ], true);
    const byMember = (id: string) => groups.find((group) => group.members.some((member) => member.id === id))!;
    expect(byMember("1").members.map((member) => member.id).sort()).toEqual(["1", "2", "3"]);
    expect(byMember("4").members).toHaveLength(1);
    expect(byMember("5").members).toHaveLength(1);
    expect(byMember("6").members).toHaveLength(1);
  });

  it("never ranks a habit with too little data as best", () => {
    const habits = [daily("long", "Long habit"), { ...daily("new", "Brand new"), startDate: "2026-12-30" }];
    const logs: AnalyticsHabitLogInput[] = [
      ...Array.from({ length: 364 }, (_, i) => ({ habitId: "long", dateKey: addDaysToDateKey("2026-01-01", i), status: (i % 2 ? "done" : "missed") as "done" | "missed" })),
      { habitId: "long", dateKey: "2026-12-31", status: "done" },
      { habitId: "new", dateKey: "2026-12-30", status: "done" },
      { habitId: "new", dateKey: "2026-12-31", status: "done" },
    ];
    const result = computeHabitRangeAnalytics({
      habits, logs, rosterByMonth: new Map(), hasAnyRoster: false, range: yearRange, todayDateKey: today, weekStartsOn: 1,
    });
    expect(result.best?.title).toBe("Long habit");
    expect(result.series.find((entry) => entry.title === "Brand new")?.eligibleForRanking).toBe(false);
  });
});
