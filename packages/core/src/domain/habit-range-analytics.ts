import type { HabitLogStatus } from "@repo/db/schema/habits";
import {
  addDaysToDateKey,
  computeHabitMonthAnalytics,
  computeHabitStreaks,
  isValidDateKey,
  shiftYearMonth,
  type AnalyticsHabitInput,
  type AnalyticsHabitLogInput,
} from "./habit-analytics";
import { titleSimilarity } from "./habit-evolution";

/**
 * Deterministic multi-month / yearly habit analytics.
 *
 * Every number is computed from ALL of the user's habits and logs in the
 * requested window — no row caps. Month membership follows the exact same
 * visibility rule as the Habits page (`selectVisibleHabitIdsForMonth`), and
 * each month is scored with `computeHabitMonthAnalytics`, so monthly figures
 * match what the user sees in the app.
 */

export const HABIT_RANGE_PRESETS = [
  "this_month",
  "last_month",
  "last_90_days",
  "year_to_date",
  "last_year",
  "all_time",
] as const;
export type HabitRangePreset = (typeof HABIT_RANGE_PRESETS)[number];

export const HABIT_RANGE_SORTS = [
  "consistency_desc",
  "consistency_asc",
  "streak_desc",
  "missed_desc",
] as const;
export type HabitRangeSort = (typeof HABIT_RANGE_SORTS)[number];

export interface RangeHabitInput extends AnalyticsHabitInput {
  readonly isArchived: boolean;
}

export interface ResolvedHabitRange {
  readonly preset: HabitRangePreset | "custom";
  readonly startDate: string;
  readonly endDate: string;
  readonly label: string;
}

export interface HabitRangeMonthPoint {
  readonly monthKey: string;
  readonly label: string;
  readonly ratePct: number | null;
  readonly achievedUnits: number;
  readonly targetUnits: number;
}

export interface HabitRangeSeries {
  readonly seriesId: string;
  readonly title: string;
  readonly memberHabitIds: readonly string[];
  readonly memberTitles: readonly string[];
  readonly isArchived: boolean;
  readonly cadenceType: RangeHabitInput["cadenceType"];
  readonly activeMonths: number;
  readonly completedDays: number;
  readonly missedDays: number;
  readonly skippedDays: number;
  readonly unloggedDays: number;
  readonly scheduledElapsedDays: number;
  readonly achievedUnits: number;
  readonly targetUnits: number;
  readonly completionRatePct: number | null;
  readonly currentStreak: number;
  readonly bestStreak: number;
  readonly streakUnit: "days" | "weeks";
  readonly eligibleForRanking: boolean;
  readonly monthly: readonly HabitRangeMonthPoint[];
}

export interface HabitRangeHighlight {
  readonly title: string;
  readonly ratePct: number;
  readonly tiedTitles: readonly string[];
}

export interface HabitRangeAnalytics {
  readonly range: ResolvedHabitRange;
  readonly todayDateKey: string;
  readonly grouping: "series" | "habit";
  readonly sortBy: HabitRangeSort;
  readonly habitQuery: string | null;
  readonly totalHabitRows: number;
  readonly totalSeries: number;
  readonly duplicateRowsMerged: number;
  readonly minEligibleDays: number;
  readonly averageHabitRatePct: number | null;
  readonly weightedRatePct: number | null;
  readonly totalCompletedDays: number;
  readonly totalMissedDays: number;
  readonly best: HabitRangeHighlight | null;
  readonly worst: HabitRangeHighlight | null;
  /** Best / worst among habits tracked for at least 75% of the range's months. */
  readonly sustainedMinMonths: number;
  readonly bestSustained: HabitRangeHighlight | null;
  readonly worstSustained: HabitRangeHighlight | null;
  readonly bestMonth: HabitRangeMonthPoint | null;
  readonly worstMonth: HabitRangeMonthPoint | null;
  readonly monthlyTrend: readonly HabitRangeMonthPoint[];
  readonly series: readonly HabitRangeSeries[];
}

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

function monthLabel(monthKey: string, multiYear: boolean): string {
  const month = MONTH_SHORT[Number(monthKey.slice(5, 7)) - 1] ?? monthKey;
  return multiYear ? `${month} ${monthKey.slice(2, 4)}` : month;
}

function formatDay(dateKey: string): string {
  const month = MONTH_SHORT[Number(dateKey.slice(5, 7)) - 1] ?? "";
  return `${month} ${Number(dateKey.slice(8, 10))}, ${dateKey.slice(0, 4)}`;
}

function monthEnd(monthKey: string): string {
  return addDaysToDateKey(`${shiftYearMonth(monthKey, 1)}-01`, -1);
}

/**
 * Clean label for a merged series: trimmed, and when copies differ only by
 * case ("exercise " vs "Exercise"), the capitalized spelling wins.
 */
function seriesDisplayTitle(members: readonly { readonly title: string }[], representative: { readonly title: string }): string {
  const preferred = representative.title.trim().replace(/\s+/g, " ");
  if (preferred !== preferred.toLowerCase()) return preferred;
  const capitalized = members
    .map((member) => member.title.trim().replace(/\s+/g, " "))
    .find((title) => title.toLowerCase() === preferred.toLowerCase() && title !== title.toLowerCase());
  return capitalized ?? preferred;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function resolveHabitAnalyticsRange(input: {
  readonly todayDateKey: string;
  readonly preset?: HabitRangePreset | null;
  readonly startDate?: string | null;
  readonly endDate?: string | null;
  readonly earliestDateKey?: string | null;
}): ResolvedHabitRange {
  const today = input.todayDateKey;
  const year = today.slice(0, 4);
  const currentMonth = today.slice(0, 7);
  const clampEnd = (value: string) => (value > today ? today : value);
  const preset = input.preset ?? (input.startDate || input.endDate ? null : "year_to_date");

  switch (preset) {
    case "this_month":
      return { preset, startDate: `${currentMonth}-01`, endDate: today, label: `This month (${formatDay(`${currentMonth}-01`)} – ${formatDay(today)})` };
    case "last_month": {
      const previous = shiftYearMonth(currentMonth, -1);
      return { preset, startDate: `${previous}-01`, endDate: monthEnd(previous), label: `Last month (${formatDay(`${previous}-01`)} – ${formatDay(monthEnd(previous))})` };
    }
    case "last_90_days":
      return { preset, startDate: addDaysToDateKey(today, -89), endDate: today, label: `Last 90 days (${formatDay(addDaysToDateKey(today, -89))} – ${formatDay(today)})` };
    case "year_to_date":
      return { preset, startDate: `${year}-01-01`, endDate: today, label: `${year} so far (Jan 1 – ${formatDay(today).replace(`, ${year}`, "")})` };
    case "last_year": {
      const previous = String(Number(year) - 1);
      return { preset, startDate: `${previous}-01-01`, endDate: `${previous}-12-31`, label: `${previous} (full year)` };
    }
    case "all_time": {
      const start = input.earliestDateKey && input.earliestDateKey <= today ? input.earliestDateKey : `${year}-01-01`;
      return { preset, startDate: start, endDate: today, label: `All time (${formatDay(start)} – ${formatDay(today)})` };
    }
    default: {
      const start = input.startDate && isValidDateKey(input.startDate) ? input.startDate : `${year}-01-01`;
      const rawEnd = input.endDate && isValidDateKey(input.endDate) ? input.endDate : today;
      const end = clampEnd(rawEnd);
      const safeStart = start > end ? end : start;
      return { preset: "custom", startDate: safeStart, endDate: end, label: `${formatDay(safeStart)} – ${formatDay(end)}` };
    }
  }
}

/**
 * Mirrors the Habits page month visibility rule:
 * 1. an explicit month roster is authoritative;
 * 2. users who use rosters elsewhere see only habits logged that month;
 * 3. legacy users see active habits plus archived habits logged that month.
 */
export function selectVisibleHabitIdsForMonth(input: {
  readonly habits: ReadonlyArray<{ readonly id: string; readonly isArchived: boolean }>;
  readonly explicitRosterIds: ReadonlySet<string>;
  readonly hasAnyRoster: boolean;
  readonly habitIdsWithLogsInMonth: ReadonlySet<string>;
}): Set<string> {
  const { habits, explicitRosterIds, hasAnyRoster, habitIdsWithLogsInMonth } = input;
  if (explicitRosterIds.size > 0) {
    return new Set(habits.filter((habit) => explicitRosterIds.has(habit.id)).map((habit) => habit.id));
  }
  if (hasAnyRoster) {
    return new Set(habits.filter((habit) => habitIdsWithLogsInMonth.has(habit.id)).map((habit) => habit.id));
  }
  return new Set(
    habits
      .filter((habit) => !habit.isArchived || habitIdsWithLogsInMonth.has(habit.id))
      .map((habit) => habit.id),
  );
}

/**
 * Groups duplicate / monthly-cloned habit rows into one series when their
 * titles are equivalent (case, punctuation, spacing or a single added
 * parenthetical qualifier). Distinct habits are never merged.
 */
export function groupHabitSeries(
  habits: readonly RangeHabitInput[],
  enabled: boolean,
): Array<{ seriesId: string; members: RangeHabitInput[] }> {
  if (!enabled) return habits.map((habit) => ({ seriesId: habit.id, members: [habit] }));
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    parent.set(id, root);
    return root;
  };
  for (const habit of habits) parent.set(habit.id, habit.id);
  for (let i = 0; i < habits.length; i++) {
    for (let j = i + 1; j < habits.length; j++) {
      if (titleSimilarity(habits[i]!.title, habits[j]!.title) === 1) {
        const a = find(habits[i]!.id);
        const b = find(habits[j]!.id);
        if (a !== b) parent.set(b, a);
      }
    }
  }
  const groups = new Map<string, RangeHabitInput[]>();
  for (const habit of habits) {
    const root = find(habit.id);
    const bucket = groups.get(root) ?? [];
    bucket.push(habit);
    groups.set(root, bucket);
  }
  return [...groups.values()].map((members) => {
    const sorted = [...members].sort((a, b) => a.startDate.localeCompare(b.startDate) || a.id.localeCompare(b.id));
    return { seriesId: sorted.length === 1 ? sorted[0]!.id : `series:${sorted[0]!.id}`, members: sorted };
  });
}

const STATUS_PRIORITY: Record<HabitLogStatus, number> = { done: 3, missed: 2, skipped: 1 };

function mergeStatus(current: HabitLogStatus | undefined, next: HabitLogStatus): HabitLogStatus {
  return current && STATUS_PRIORITY[current] >= STATUS_PRIORITY[next] ? current : next;
}

function pickRepresentative(members: readonly RangeHabitInput[]): RangeHabitInput {
  return [...members].sort((a, b) =>
    Number(a.isArchived) - Number(b.isArchived) || b.startDate.localeCompare(a.startDate) || a.id.localeCompare(b.id))[0]!;
}

function monthsBetween(startDate: string, endDate: string): string[] {
  const months: string[] = [];
  let cursor = startDate.slice(0, 7);
  const last = endDate.slice(0, 7);
  while (cursor <= last && months.length < 240) {
    months.push(cursor);
    cursor = shiftYearMonth(cursor, 1);
  }
  return months;
}

function rangeDays(startDate: string, endDate: string): number {
  const toMs = (key: string) => Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10)));
  return Math.max(0, Math.round((toMs(endDate) - toMs(startDate)) / 86_400_000) + 1);
}

function matchesQuery(title: string, query: string): boolean {
  const norm = (value: string) => value.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const haystack = ` ${norm(title)} `;
  const needle = norm(query);
  if (!needle) return true;
  if (haystack.includes(` ${needle} `) || haystack.includes(needle)) return true;
  return needle.split(" ").filter((token) => token.length > 2).every((token) => haystack.includes(token));
}

export function computeHabitRangeAnalytics(input: {
  readonly habits: readonly RangeHabitInput[];
  readonly logs: readonly AnalyticsHabitLogInput[];
  readonly rosterByMonth: ReadonlyMap<string, ReadonlySet<string>>;
  readonly hasAnyRoster: boolean;
  readonly range: ResolvedHabitRange;
  readonly todayDateKey: string;
  readonly weekStartsOn: 0 | 1;
  readonly groupDuplicatesByTitle?: boolean;
  readonly sortBy?: HabitRangeSort;
  readonly habitQuery?: string | null;
  readonly includeArchived?: boolean;
}): HabitRangeAnalytics {
  const {
    habits,
    logs,
    rosterByMonth,
    hasAnyRoster,
    range,
    todayDateKey,
    weekStartsOn,
  } = input;
  const grouping = input.groupDuplicatesByTitle === false ? "habit" : "series";
  const sortBy = input.sortBy ?? "consistency_desc";
  const habitQuery = input.habitQuery?.trim() || null;
  const startDate = range.startDate;
  const endDate = range.endDate > todayDateKey ? todayDateKey : range.endDate;
  const months = startDate <= endDate ? monthsBetween(startDate, endDate) : [];
  const multiYear = new Set(months.map((month) => month.slice(0, 4))).size > 1;

  const logsByHabit = new Map<string, Map<string, HabitLogStatus>>();
  const habitIdsWithLogsByMonth = new Map<string, Set<string>>();
  for (const log of logs) {
    const byDate = logsByHabit.get(log.habitId) ?? new Map<string, HabitLogStatus>();
    byDate.set(log.dateKey, log.status);
    logsByHabit.set(log.habitId, byDate);
    const monthKey = log.dateKey.slice(0, 7);
    const ids = habitIdsWithLogsByMonth.get(monthKey) ?? new Set<string>();
    ids.add(log.habitId);
    habitIdsWithLogsByMonth.set(monthKey, ids);
  }

  const groups = groupHabitSeries(habits, grouping === "series");
  const visibleByMonth = new Map<string, Set<string>>();
  for (const monthKey of months) {
    visibleByMonth.set(monthKey, selectVisibleHabitIdsForMonth({
      habits,
      explicitRosterIds: rosterByMonth.get(monthKey) ?? new Set<string>(),
      hasAnyRoster,
      habitIdsWithLogsInMonth: habitIdsWithLogsByMonth.get(monthKey) ?? new Set<string>(),
    }));
  }

  const totals = new Map<string, {
    completed: number; missed: number; skipped: number; scheduledElapsed: number;
    achieved: number; target: number; activeMonths: number; monthly: HabitRangeMonthPoint[];
  }>();
  for (const group of groups) {
    totals.set(group.seriesId, { completed: 0, missed: 0, skipped: 0, scheduledElapsed: 0, achieved: 0, target: 0, activeMonths: 0, monthly: [] });
  }

  const monthlyTrend: HabitRangeMonthPoint[] = [];
  for (const monthKey of months) {
    const visible = visibleByMonth.get(monthKey)!;
    const monthStart = `${monthKey}-01`;
    const clipStart = startDate > monthStart ? startDate : monthStart;

    // Page-parity month score over individual habits (unweighted mean of rates).
    const individual = habits.filter((habit) => visible.has(habit.id)).map((habit) => ({
      ...habit,
      startDate: habit.startDate > clipStart ? habit.startDate : clipStart,
    }));
    const monthLogs = logs.filter((log) => log.dateKey >= clipStart && log.dateKey <= endDate && log.dateKey.startsWith(monthKey));
    const individualAnalytics = computeHabitMonthAnalytics({
      yearMonth: monthKey,
      todayDateKey: endDate,
      weekStartsOn,
      scoringMode: "elapsed",
      habits: individual,
      logs: monthLogs,
    });
    const rate = individualAnalytics.monthlyProgress.rate;
    monthlyTrend.push({
      monthKey,
      label: monthLabel(monthKey, multiYear),
      ratePct: rate === null ? null : round1(rate * 100),
      achievedUnits: individualAnalytics.monthlyProgress.completedUnits,
      targetUnits: individualAnalytics.monthlyProgress.targetUnits,
    });

    // Series score (duplicates merged per day so nothing is double-counted).
    const syntheticHabits: AnalyticsHabitInput[] = [];
    const syntheticLogs: AnalyticsHabitLogInput[] = [];
    for (const group of groups) {
      const visibleMembers = group.members.filter((member) => visible.has(member.id));
      if (visibleMembers.length === 0) continue;
      const representative = pickRepresentative(visibleMembers);
      const earliest = visibleMembers.reduce((min, member) => (member.startDate < min ? member.startDate : min), visibleMembers[0]!.startDate);
      syntheticHabits.push({
        id: group.seriesId,
        title: representative.title,
        cadenceType: representative.cadenceType,
        scheduledDays: representative.scheduledDays,
        weeklyTargetCount: representative.weeklyTargetCount,
        startDate: earliest > clipStart ? earliest : clipStart,
      });
      const merged = new Map<string, HabitLogStatus>();
      for (const member of visibleMembers) {
        for (const [dateKey, status] of logsByHabit.get(member.id) ?? []) {
          if (dateKey < clipStart || dateKey > endDate || !dateKey.startsWith(monthKey)) continue;
          merged.set(dateKey, mergeStatus(merged.get(dateKey), status));
        }
      }
      for (const [dateKey, status] of merged) syntheticLogs.push({ habitId: group.seriesId, dateKey, status });
    }
    const seriesAnalytics = computeHabitMonthAnalytics({
      yearMonth: monthKey,
      todayDateKey: endDate,
      weekStartsOn,
      scoringMode: "elapsed",
      habits: syntheticHabits,
      logs: syntheticLogs,
    });
    for (const synthetic of syntheticHabits) {
      const summary = seriesAnalytics.byHabitId[synthetic.id];
      const bucket = totals.get(synthetic.id);
      if (!summary || !bucket) continue;
      const achieved = summary.completionRate === null ? 0 : Math.round(summary.completionRate * summary.scheduledCount);
      bucket.completed += summary.doneCount;
      bucket.missed += summary.missedCount;
      bucket.skipped += summary.skippedCount;
      bucket.scheduledElapsed += summary.elapsedScheduledDays;
      bucket.achieved += achieved;
      bucket.target += summary.scheduledCount;
      bucket.activeMonths += 1;
      bucket.monthly.push({
        monthKey,
        label: monthLabel(monthKey, multiYear),
        ratePct: summary.completionRate === null ? null : round1(summary.completionRate * 100),
        achievedUnits: achieved,
        targetUnits: summary.scheduledCount,
      });
    }
  }

  const elapsedRangeDays = startDate <= endDate ? rangeDays(startDate, endDate) : 0;
  const minEligibleDays = Math.min(14, Math.max(3, Math.ceil(elapsedRangeDays / 10)));

  let series: HabitRangeSeries[] = groups.flatMap((group) => {
    const bucket = totals.get(group.seriesId)!;
    if (bucket.activeMonths === 0) return [];
    const representative = pickRepresentative(group.members);
    const earliest = group.members.reduce((min, member) => (member.startDate < min ? member.startDate : min), group.members[0]!.startDate);
    const merged = new Map<string, HabitLogStatus>();
    for (const member of group.members) {
      for (const [dateKey, status] of logsByHabit.get(member.id) ?? []) {
        if (dateKey < startDate || dateKey > endDate) continue;
        merged.set(dateKey, mergeStatus(merged.get(dateKey), status));
      }
    }
    const streaks = computeHabitStreaks(
      {
        id: group.seriesId,
        title: representative.title,
        cadenceType: representative.cadenceType,
        scheduledDays: representative.scheduledDays,
        weeklyTargetCount: representative.weeklyTargetCount,
        startDate: earliest > startDate ? earliest : startDate,
      },
      merged,
      endDate,
      weekStartsOn,
    );
    const rate = bucket.target > 0 ? Math.min(bucket.achieved / bucket.target, 1) : null;
    return [{
      seriesId: group.seriesId,
      title: seriesDisplayTitle(group.members, representative),
      memberHabitIds: group.members.map((member) => member.id),
      memberTitles: [...new Set(group.members.map((member) => member.title))],
      isArchived: group.members.every((member) => member.isArchived),
      cadenceType: representative.cadenceType,
      activeMonths: bucket.activeMonths,
      completedDays: bucket.completed,
      missedDays: bucket.missed,
      skippedDays: bucket.skipped,
      unloggedDays: Math.max(0, bucket.scheduledElapsed - bucket.completed - bucket.missed),
      scheduledElapsedDays: bucket.scheduledElapsed,
      achievedUnits: bucket.achieved,
      targetUnits: bucket.target,
      completionRatePct: rate === null ? null : round1(rate * 100),
      currentStreak: streaks.currentStreak,
      bestStreak: streaks.bestStreak,
      streakUnit: streaks.streakUnit,
      eligibleForRanking: rate !== null && bucket.scheduledElapsed >= minEligibleDays,
      monthly: bucket.monthly,
    }];
  });

  if (input.includeArchived === false) series = series.filter((entry) => !entry.isArchived);
  if (habitQuery) series = series.filter((entry) => entry.memberTitles.some((title) => matchesQuery(title, habitQuery)));

  const rateOf = (entry: HabitRangeSeries) => entry.completionRatePct ?? -1;
  const notDone = (entry: HabitRangeSeries) => entry.missedDays + entry.unloggedDays;
  const compare: Record<HabitRangeSort, (a: HabitRangeSeries, b: HabitRangeSeries) => number> = {
    consistency_desc: (a, b) => rateOf(b) - rateOf(a) || b.targetUnits - a.targetUnits,
    consistency_asc: (a, b) => rateOf(a) - rateOf(b) || b.targetUnits - a.targetUnits,
    streak_desc: (a, b) => b.bestStreak - a.bestStreak || rateOf(b) - rateOf(a),
    missed_desc: (a, b) => notDone(b) - notDone(a) || rateOf(a) - rateOf(b),
  };
  series.sort((a, b) =>
    Number(b.eligibleForRanking) - Number(a.eligibleForRanking) ||
    compare[sortBy](a, b) ||
    a.title.localeCompare(b.title));

  const eligible = series.filter((entry) => entry.eligibleForRanking && entry.completionRatePct !== null);
  const highlight = (pool: readonly HabitRangeSeries[], pick: "max" | "min"): HabitRangeHighlight | null => {
    if (pool.length === 0) return null;
    const rates = pool.map((entry) => entry.completionRatePct!);
    const target = pick === "max" ? Math.max(...rates) : Math.min(...rates);
    const tied = pool
      .filter((entry) => entry.completionRatePct === target)
      .sort((a, b) => b.targetUnits - a.targetUnits || a.title.localeCompare(b.title));
    // tiedTitles lists the OTHER habits sharing the winning rate.
    return { title: tied[0]!.title, ratePct: target, tiedTitles: tied.slice(1).map((entry) => entry.title) };
  };
  const bestAndWorst = (pool: readonly HabitRangeSeries[]) => {
    const top = highlight(pool, "max");
    const low = pool.length >= 2 ? highlight(pool, "min") : null;
    return { top, low: low && top && low.ratePct !== top.ratePct ? low : null };
  };
  const { top: best, low: worst } = bestAndWorst(eligible);
  const sustainedMinMonths = Math.max(1, Math.ceil(months.length * 0.75));
  const sustained = bestAndWorst(eligible.filter((entry) => entry.activeMonths >= sustainedMinMonths));

  const scoredMonths = monthlyTrend.filter((point) => point.ratePct !== null);
  const bestMonth = scoredMonths.length
    ? scoredMonths.reduce((top, point) => (point.ratePct! > top.ratePct! ? point : top))
    : null;
  const worstMonth = scoredMonths.length > 1
    ? scoredMonths.reduce((low, point) => (point.ratePct! < low.ratePct! ? point : low))
    : null;

  const averageHabitRatePct = eligible.length
    ? round1(eligible.reduce((sum, entry) => sum + entry.completionRatePct!, 0) / eligible.length)
    : null;
  const achievedTotal = series.reduce((sum, entry) => sum + entry.achievedUnits, 0);
  const targetTotal = series.reduce((sum, entry) => sum + entry.targetUnits, 0);

  return {
    range: { ...range, endDate },
    todayDateKey,
    grouping,
    sortBy,
    habitQuery,
    totalHabitRows: habits.length,
    totalSeries: series.length,
    duplicateRowsMerged: groups.reduce((sum, group) => sum + Math.max(0, group.members.length - 1), 0),
    minEligibleDays,
    averageHabitRatePct,
    weightedRatePct: targetTotal > 0 ? round1((achievedTotal / targetTotal) * 100) : null,
    totalCompletedDays: series.reduce((sum, entry) => sum + entry.completedDays, 0),
    totalMissedDays: series.reduce((sum, entry) => sum + entry.missedDays, 0),
    best,
    worst,
    sustainedMinMonths,
    bestSustained: sustained.top,
    worstSustained: sustained.low,
    bestMonth,
    worstMonth,
    monthlyTrend,
    series,
  };
}

/** Number of calendar months spanned by a range (helper for callers / UI). */
export function countRangeMonths(range: Pick<ResolvedHabitRange, "startDate" | "endDate">): number {
  return range.startDate <= range.endDate ? monthsBetween(range.startDate, range.endDate).length : 0;
}
