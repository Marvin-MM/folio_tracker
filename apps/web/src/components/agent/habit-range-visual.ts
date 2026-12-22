import type { HabitAnalyticsRangeResult, VisualReportResult, VisualTone } from "@repo/contracts";

const MAX_ROWS = 80;

function toneForRate(rate: number | null): VisualTone {
  if (rate === null) return "neutral";
  if (rate >= 75) return "done";
  if (rate >= 50) return "collab";
  if (rate >= 30) return "reminder";
  return "overdue";
}

function pct(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : `${value}%`;
}

function streak(value: number, unit: "days" | "weeks"): string {
  return `${value} ${unit === "weeks" ? (value === 1 ? "wk" : "wks") : value === 1 ? "day" : "days"}`;
}

/**
 * Deterministic Pillar 1 card for `getHabitAnalyticsRange`: every number comes
 * straight from the server result, so nothing the model writes can change it.
 */
export function habitRangeToVisualReport(result: HabitAnalyticsRangeResult): VisualReportResult {
  const ranked = result.series.filter((series) => series.eligibleForRanking && series.completionRatePct !== null);
  const unranked = result.series.filter((series) => !series.eligibleForRanking || series.completionRatePct === null);
  const rows = [...ranked, ...unranked].slice(0, MAX_ROWS).map((series) => ({
    label: series.title,
    value: series.completionRatePct ?? 0,
    max: 100,
    displayValue: pct(series.completionRatePct),
    tone: series.eligibleForRanking ? toneForRate(series.completionRatePct) : ("neutral" as const),
    badges: [
      ...(series.memberHabitIds.length > 1 ? [`${series.memberHabitIds.length} rows merged`] : []),
      ...(series.isArchived ? ["Archived"] : []),
      ...(!series.eligibleForRanking ? ["Too new to rank"] : []),
    ].slice(0, 3),
    stats: [
      { label: "Done", value: `${series.completedDays} days` },
      { label: "Missed", value: `${series.missedDays} days` },
      { label: "Skipped", value: `${series.skippedDays} days` },
      { label: "Scheduled", value: `${series.scheduledElapsedDays} days` },
      { label: "Current streak", value: streak(series.currentStreak, series.streakUnit) },
      { label: "Best streak", value: streak(series.bestStreak, series.streakUnit) },
    ],
    trend: series.monthly.slice(-24).map((point) => ({ label: point.label, value: point.ratePct })),
  }));

  const sustainedBest = result.bestSustained ?? result.best;
  const sustainedWorst = result.worstSustained ?? result.worst;
  const kpis = [
    { label: "Average consistency", value: pct(result.averageHabitRatePct), detail: `${result.totalSeries} habits`, tone: toneForRate(result.averageHabitRatePct) },
    { label: "Days done", value: new Intl.NumberFormat().format(result.totalCompletedDays), detail: `${new Intl.NumberFormat().format(result.totalMissedDays)} missed`, tone: "done" as const },
    ...(sustainedBest ? [{ label: "Most consistent", value: pct(sustainedBest.ratePct), detail: sustainedBest.title, tone: "done" as const }] : []),
    ...(sustainedWorst ? [{ label: "Least consistent", value: pct(sustainedWorst.ratePct), detail: sustainedWorst.title, tone: "overdue" as const }] : []),
  ].slice(0, 4);

  const trend = result.monthlyTrend.slice(-36);
  const blocks: VisualReportResult["blocks"] = [{ type: "kpi_strip", items: kpis }];
  if (trend.length > 1) {
    blocks.push({
      type: "line_chart",
      title: "Monthly consistency",
      description: result.bestMonth && result.worstMonth
        ? `Best ${result.bestMonth.label} (${pct(result.bestMonth.ratePct)}), weakest ${result.worstMonth.label} (${pct(result.worstMonth.ratePct)})`
        : undefined,
      xKey: "month",
      unit: "%",
      yDomain: "percent",
      series: [{ key: "rate", label: "Consistency", tone: "done" }],
      data: trend.map((point): Record<string, string | number> =>
        point.ratePct === null ? { month: point.label } : { month: point.label, rate: point.ratePct }),
    });
  }
  if (rows.length > 0) {
    blocks.push({
      type: "leaderboard",
      title: result.sortBy === "consistency_asc" ? "Least consistent first" : result.sortBy === "streak_desc" ? "Longest streaks first" : result.sortBy === "missed_desc" ? "Most missed first" : "Most consistent first",
      description: `Tap a habit for its days, streaks, and monthly trend. Habits need ${result.minEligibleDays}+ scheduled days to rank.`,
      metricLabel: "Consistency",
      unit: "%",
      rows,
    });
  }

  return {
    kind: "workspace.visual_report",
    title: result.habitQuery ? `${result.habitQuery} · ${result.range.label}` : `Habit consistency · ${result.range.label}`,
    subtitle: `${result.range.startDate} to ${result.range.endDate}${result.duplicateRowsMerged ? ` · ${result.duplicateRowsMerged} duplicate ${result.duplicateRowsMerged === 1 ? "row" : "rows"} merged` : ""}`,
    scopeLabel: `${result.totalHabitRows} habit rows`,
    blocks,
  };
}
