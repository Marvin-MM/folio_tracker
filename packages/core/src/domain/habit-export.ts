import type {
  HabitLogRecord,
  HabitLogStatus,
  HabitMissReason,
  HabitRecord,
} from "@repo/db/schema";
import {
  computeHabitStreaks,
  getDayOfWeekFromDateKey,
  isValidYearMonth,
  parseScheduledDaysJson,
} from "./habit-analytics";
import {
  buildXlsxWorkbook,
  quoteSheetName,
  toExcelCol,
  type XlsxCellInput,
  type XlsxChartSpec,
  type XlsxSheetSpec,
} from "./xlsx-writer";

export type HabitExportFormat = "xlsx" | "csv";
export type HabitExportScope = "all" | "year" | "month";
export type HabitCsvLayout = "history" | "matrix" | "catalog";

export interface HabitExportOptions {
  format: HabitExportFormat;
  scope: HabitExportScope;
  /** Required when scope === "year" (YYYY) */
  year?: string;
  /** Required when scope === "month" (YYYY-MM) */
  month?: string;
  /** Only used when format === "csv" (default "history") */
  csvLayout?: HabitCsvLayout;
  /** Include Overview & Habits Catalog sheets in .xlsx (default true) */
  includeAnalytics?: boolean;
  /** Include native OOXML charts in .xlsx (default true) */
  includeCharts?: boolean;
}

export interface HabitExportSourceData {
  habits: HabitRecord[];
  logs: HabitLogRecord[];
  /** Map of yearMonth (`YYYY-MM`) -> enrolled habit IDs for that month */
  monthRosters: Map<string, Set<string>>;
  timezone: string;
  todayDateKey: string;
  weekStartsOn: 0 | 1;
}

export interface HabitExportResult {
  filename: string;
  contentType: string;
  bytes: Uint8Array;
  monthsExported: string[];
  habitCount: number;
  logCount: number;
}

const MONTH_SHORT_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

const STATUS_SYMBOL: Record<HabitLogStatus, string> = {
  done: "✔",
  missed: "✗",
  skipped: "⚠",
};

const MISS_REASON_LABELS: Record<HabitMissReason, string> = {
  tired: "Tired / Low energy",
  work: "Work overload",
  travel: "Travel / Away",
  forgot: "Forgot",
  sick: "Sick / Recovery",
  low_motivation: "Low motivation",
  other: "Other",
};

const FORMULA_INJECTION_PREFIX = /^[=+\-@\t\r]/;

function getDaysInYearMonth(yearMonth: string): number {
  const [yStr, mStr] = yearMonth.split("-");
  const y = Number(yStr);
  const m = Number(mStr);
  if (!Number.isInteger(y) || !Number.isInteger(m) || m < 1 || m > 12) return 31;
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * Neutralizes spreadsheet formula injection (CWE-1236) on user-authored text
 * fields when writing CSV or Excel cells so Excel/Sheets never execute text.
 */
export function sanitizeSpreadsheetText(raw: string): string {
  const cleaned = raw.replace(/\r\n/g, " ").replace(/[\r\n]/g, " ").trim();
  if (!cleaned) return "";
  return FORMULA_INJECTION_PREFIX.test(cleaned) ? `'${cleaned}` : cleaned;
}

function escapeCsvCell(raw: string): string {
  const safe = sanitizeSpreadsheetText(raw);
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

function toCsvRow(cells: string[]): string {
  return cells.map(escapeCsvCell).join(",");
}

export function formatMonthSheetName(yearMonth: string): string {
  const [yStr, mStr] = yearMonth.split("-");
  const monthIdx = Number(mStr) - 1;
  const label = MONTH_SHORT_NAMES[monthIdx];
  return label && yStr ? `${label} ${yStr}` : yearMonth;
}

function formatCadenceForCatalog(habit: HabitRecord): string {
  if (habit.cadenceType === "daily") return "daily";
  if (habit.cadenceType === "weekly_target") {
    return `${habit.weeklyTargetCount ?? 3}x/week`;
  }
  const days = parseScheduledDaysJson(habit.scheduledDaysJson);
  const labels = days
    .map((d) => WEEKDAY_SHORT[d])
    .filter((x): x is (typeof WEEKDAY_SHORT)[number] => Boolean(x));
  return labels.length > 0 ? labels.join(" ") : "daily";
}

function collectExportMonths(
  data: HabitExportSourceData,
  options: HabitExportOptions
): string[] {
  const currentMonth = data.todayDateKey.slice(0, 7);

  if (options.scope === "month") {
    const target =
      options.month && isValidYearMonth(options.month)
        ? options.month
        : currentMonth;
    return [target];
  }

  const monthSet = new Set<string>();
  for (const log of data.logs) {
    const ym = log.dateKey.slice(0, 7);
    if (isValidYearMonth(ym)) monthSet.add(ym);
  }
  for (const ym of data.monthRosters.keys()) {
    if (isValidYearMonth(ym)) monthSet.add(ym);
  }

  let months = Array.from(monthSet).sort((a, b) => a.localeCompare(b));

  if (options.scope === "year") {
    const targetYear =
      options.year && /^\d{4}$/.test(options.year)
        ? options.year
        : data.todayDateKey.slice(0, 4);
    months = months.filter((ym) => ym.startsWith(`${targetYear}-`));
    if (months.length === 0) {
      months = [
        targetYear === data.todayDateKey.slice(0, 4)
          ? currentMonth
          : `${targetYear}-01`,
      ];
    }
    return months;
  }

  if (months.length === 0) {
    return [currentMonth];
  }

  return months;
}

function resolveHabitsForMonth(
  yearMonth: string,
  allHabits: HabitRecord[],
  monthRosters: Map<string, Set<string>>,
  monthLogs: HabitLogRecord[]
): HabitRecord[] {
  const rosterIds = monthRosters.get(yearMonth);
  const loggedIds = new Set(monthLogs.map((l) => l.habitId));
  const daysInMonth = getDaysInYearMonth(yearMonth);
  const monthEndDate = `${yearMonth}-${String(daysInMonth).padStart(2, "0")}`;

  if (rosterIds && rosterIds.size > 0) {
    return allHabits.filter((h) => rosterIds.has(h.id) || loggedIds.has(h.id));
  }

  if (loggedIds.size > 0) {
    return allHabits.filter(
      (h) => loggedIds.has(h.id) || (!h.isArchived && h.startDate <= monthEndDate)
    );
  }

  return allHabits.filter((h) => !h.isArchived && h.startDate <= monthEndDate);
}

interface MonthExportSummary {
  yearMonth: string;
  sheetName: string;
  habitCount: number;
  done: number;
  missed: number;
  skipped: number;
  rate: number;
}

function buildMonthWorksheet(
  yearMonth: string,
  monthHabits: HabitRecord[],
  monthLogs: HabitLogRecord[],
  includeCharts: boolean
): { sheet: XlsxSheetSpec; summary: MonthExportSummary } {
  const sheetName = formatMonthSheetName(yearMonth);
  const daysInMonth = getDaysInYearMonth(yearMonth);

  const logsByHabitDay = new Map<string, HabitLogStatus>();
  for (const log of monthLogs) {
    logsByHabitDay.set(`${log.habitId}|${log.dateKey}`, log.status);
  }

  // Row 1 (index 0): Importer-compatible header:
  // Col A = "Habit", Cols B.. = "1 Mon", "2 Tue", ..., followed by Done/Missed/Skipped/Rate %
  const headerRow: XlsxCellInput[] = [
    { type: "string", value: "Habit", style: 3 },
  ];
  for (let day = 1; day <= daysInMonth; day++) {
    const dateKey = `${yearMonth}-${String(day).padStart(2, "0")}`;
    const wd = WEEKDAY_SHORT[getDayOfWeekFromDateKey(dateKey)] ?? "";
    headerRow.push({ type: "string", value: `${day} ${wd}`, style: 3 });
  }
  headerRow.push(
    { type: "string", value: "Done", style: 3 },
    { type: "string", value: "Missed", style: 3 },
    { type: "string", value: "Skipped", style: 3 },
    { type: "string", value: "Rate %", style: 3 }
  );

  const rows: XlsxCellInput[][] = [headerRow];
  const lastDayColLetter = toExcelCol(daysInMonth);
  const doneColIdx = daysInMonth + 1;
  const missedColIdx = daysInMonth + 2;
  const doneColLetter = toExcelCol(doneColIdx);
  const missedColLetter = toExcelCol(missedColIdx);

  const dailyDoneCounts = new Array<number>(daysInMonth).fill(0);
  const dailyLoggedCounts = new Array<number>(daysInMonth).fill(0);
  let monthDone = 0;
  let monthMissed = 0;
  let monthSkipped = 0;

  monthHabits.forEach((habit, idx) => {
    const excelRowNum = idx + 2; // Row 1 is header
    const row: XlsxCellInput[] = [
      { type: "string", value: sanitizeSpreadsheetText(habit.title), style: 8 },
    ];
    let hDone = 0;
    let hMissed = 0;
    let hSkipped = 0;

    for (let day = 1; day <= daysInMonth; day++) {
      const dateKey = `${yearMonth}-${String(day).padStart(2, "0")}`;
      const status = logsByHabitDay.get(`${habit.id}|${dateKey}`);
      if (status === "done") {
        hDone += 1;
        dailyDoneCounts[day - 1]! += 1;
        dailyLoggedCounts[day - 1]! += 1;
        row.push({ type: "string", value: STATUS_SYMBOL.done, style: 4 });
      } else if (status === "missed") {
        hMissed += 1;
        dailyLoggedCounts[day - 1]! += 1;
        row.push({ type: "string", value: STATUS_SYMBOL.missed, style: 5 });
      } else if (status === "skipped") {
        hSkipped += 1;
        row.push({ type: "string", value: STATUS_SYMBOL.skipped, style: 6 });
      } else {
        row.push({ type: "string", value: "", style: 7 });
      }
    }

    monthDone += hDone;
    monthMissed += hMissed;
    monthSkipped += hSkipped;

    const denom = hDone + hMissed;
    const rate = denom > 0 ? Number((hDone / denom).toFixed(4)) : 0;

    row.push(
      {
        type: "formula",
        formula: `COUNTIF(B${excelRowNum}:${lastDayColLetter}${excelRowNum},"✔")`,
        cachedValue: hDone,
        style: 9,
      },
      {
        type: "formula",
        formula: `COUNTIF(B${excelRowNum}:${lastDayColLetter}${excelRowNum},"✗")`,
        cachedValue: hMissed,
        style: 9,
      },
      {
        type: "formula",
        formula: `COUNTIF(B${excelRowNum}:${lastDayColLetter}${excelRowNum},"⚠")`,
        cachedValue: hSkipped,
        style: 9,
      },
      {
        type: "formula",
        formula: `IF((${doneColLetter}${excelRowNum}+${missedColLetter}${excelRowNum})>0,${doneColLetter}${excelRowNum}/(${doneColLetter}${excelRowNum}+${missedColLetter}${excelRowNum}),0)`,
        cachedValue: rate,
        style: 10,
      }
    );

    rows.push(row);
  });

  // Summary rows use exact titles in `SUMMARY_ROW_LABELS` so re-importing skips them cleanly
  const firstHabitRow = 2;
  const lastHabitRow = Math.max(2, monthHabits.length + 1);
  const dailyTotalRowIdx = rows.length;
  const dailyTotalRowNum = dailyTotalRowIdx + 1;

  const dailyTotalRow: XlsxCellInput[] = [
    { type: "string", value: "Daily Total", style: 11 },
  ];
  const completionRateRow: XlsxCellInput[] = [
    { type: "string", value: "Completion Rate", style: 11 },
  ];

  for (let day = 1; day <= daysInMonth; day++) {
    const colLetter = toExcelCol(day);
    const doneDay = dailyDoneCounts[day - 1] ?? 0;
    const loggedDay = dailyLoggedCounts[day - 1] ?? 0;
    const dayRate = loggedDay > 0 ? Number((doneDay / loggedDay).toFixed(4)) : 0;

    dailyTotalRow.push(
      monthHabits.length > 0
        ? {
            type: "formula",
            formula: `COUNTIF(${colLetter}${firstHabitRow}:${colLetter}${lastHabitRow},"✔")`,
            cachedValue: doneDay,
            style: 12,
          }
        : { type: "number", value: 0, style: 12 }
    );

    completionRateRow.push(
      monthHabits.length > 0
        ? {
            type: "formula",
            formula: `IF((COUNTIF(${colLetter}${firstHabitRow}:${colLetter}${lastHabitRow},"✔")+COUNTIF(${colLetter}${firstHabitRow}:${colLetter}${lastHabitRow},"✗"))>0,COUNTIF(${colLetter}${firstHabitRow}:${colLetter}${lastHabitRow},"✔")/(COUNTIF(${colLetter}${firstHabitRow}:${colLetter}${lastHabitRow},"✔")+COUNTIF(${colLetter}${firstHabitRow}:${colLetter}${lastHabitRow},"✗")),0)`,
            cachedValue: dayRate,
            style: 13,
          }
        : { type: "number", value: 0, style: 13 }
    );
  }

  const totalDenom = monthDone + monthMissed;
  const monthRate = totalDenom > 0 ? Number((monthDone / totalDenom).toFixed(4)) : 0;

  dailyTotalRow.push(
    monthHabits.length > 0
      ? {
          type: "formula",
          formula: `SUM(${doneColLetter}${firstHabitRow}:${doneColLetter}${lastHabitRow})`,
          cachedValue: monthDone,
          style: 12,
        }
      : { type: "number", value: 0, style: 12 },
    monthHabits.length > 0
      ? {
          type: "formula",
          formula: `SUM(${missedColLetter}${firstHabitRow}:${missedColLetter}${lastHabitRow})`,
          cachedValue: monthMissed,
          style: 12,
        }
      : { type: "number", value: 0, style: 12 },
    monthHabits.length > 0
      ? {
          type: "formula",
          formula: `SUM(${toExcelCol(daysInMonth + 3)}${firstHabitRow}:${toExcelCol(daysInMonth + 3)}${lastHabitRow})`,
          cachedValue: monthSkipped,
          style: 12,
        }
      : { type: "number", value: 0, style: 12 },
    {
      type: "formula",
      formula: `IF((${doneColLetter}${dailyTotalRowNum}+${missedColLetter}${dailyTotalRowNum})>0,${doneColLetter}${dailyTotalRowNum}/(${doneColLetter}${dailyTotalRowNum}+${missedColLetter}${dailyTotalRowNum}),0)`,
      cachedValue: monthRate,
      style: 13,
    }
  );

  rows.push(dailyTotalRow, completionRateRow);

  const charts: XlsxChartSpec[] = [];
  if (includeCharts && monthHabits.length > 0 && monthDone + monthMissed > 0) {
    const quoted = quoteSheetName(sheetName);
    const chartStartRow = rows.length + 1;
    charts.push({
      kind: "col",
      title: `${sheetName} · Daily Habits Completed`,
      categoriesRef: `${quoted}!$B$1:$${lastDayColLetter}$1`,
      series: [
        {
          name: "Done",
          valuesRef: `${quoted}!$B$${dailyTotalRowNum}:$${lastDayColLetter}$${dailyTotalRowNum}`,
          colorHex: "2E6B4E",
        },
      ],
      anchor: {
        fromCol: 0,
        fromRow: chartStartRow,
        toCol: Math.min(14, daysInMonth),
        toRow: chartStartRow + 13,
      },
    });
  }

  const colWidths = [
    28,
    ...Array.from({ length: daysInMonth }, () => 6.4),
    7.5,
    7.5,
    8,
    9,
  ];

  return {
    sheet: {
      name: sheetName,
      rows,
      colWidths,
      rowHeights: { 0: 26 },
      freezePane: { col: 1, row: 1 },
      charts,
    },
    summary: {
      yearMonth,
      sheetName,
      habitCount: monthHabits.length,
      done: monthDone,
      missed: monthMissed,
      skipped: monthSkipped,
      rate: monthRate,
    },
  };
}

function buildOverviewWorksheet(params: {
  data: HabitExportSourceData;
  monthSummaries: MonthExportSummary[];
  scopedLogs: HabitLogRecord[];
  scopedHabits: HabitRecord[];
  scopeLabel: string;
  includeCharts: boolean;
}): XlsxSheetSpec {
  const { data, monthSummaries, scopedLogs, scopedHabits, scopeLabel, includeCharts } =
    params;

  let totalDone = 0;
  let totalMissed = 0;
  let totalSkipped = 0;
  const missReasonCounts = new Map<HabitMissReason, number>();
  const logsByHabit = new Map<string, Map<string, HabitLogStatus>>();

  for (const log of scopedLogs) {
    if (log.status === "done") totalDone += 1;
    else if (log.status === "missed") {
      totalMissed += 1;
      if (log.missReason) {
        missReasonCounts.set(
          log.missReason,
          (missReasonCounts.get(log.missReason) ?? 0) + 1
        );
      }
    } else if (log.status === "skipped") totalSkipped += 1;

    let map = logsByHabit.get(log.habitId);
    if (!map) {
      map = new Map();
      logsByHabit.set(log.habitId, map);
    }
    map.set(log.dateKey, log.status);
  }

  const overallDenom = totalDone + totalMissed;
  const overallRate =
    overallDenom > 0 ? Number((totalDone / overallDenom).toFixed(4)) : 0;

  const rows: XlsxCellInput[][] = [
    [{ type: "string", value: "Folio · Habit Tracker Analytics Overview", style: 1 }],
    [
      {
        type: "string",
        value: `Scope: ${scopeLabel} · Exported ${data.todayDateKey} (${data.timezone}) · Each month sheet matches Folio's History Importer.`,
        style: 14,
      },
    ],
    [],
    [
      { type: "string", value: "Metric", style: 3 },
      { type: "string", value: "Value", style: 3 },
      null,
      { type: "string", value: "Legend", style: 3 },
      { type: "string", value: "Meaning", style: 3 },
    ],
    [
      { type: "string", value: "Months Exported", style: 8 },
      { type: "number", value: monthSummaries.length, style: 9 },
      null,
      { type: "string", value: "✔", style: 4 },
      { type: "string", value: "Done", style: 8 },
    ],
    [
      { type: "string", value: "Habits Included", style: 8 },
      { type: "number", value: scopedHabits.length, style: 9 },
      null,
      { type: "string", value: "✗", style: 5 },
      { type: "string", value: "Missed", style: 8 },
    ],
    [
      { type: "string", value: "Total Done", style: 8 },
      { type: "number", value: totalDone, style: 9 },
      null,
      { type: "string", value: "⚠", style: 6 },
      { type: "string", value: "Skipped / Rest day", style: 8 },
    ],
    [
      { type: "string", value: "Total Missed", style: 8 },
      { type: "number", value: totalMissed, style: 9 },
    ],
    [
      { type: "string", value: "Total Skipped", style: 8 },
      { type: "number", value: totalSkipped, style: 9 },
    ],
    [
      { type: "string", value: "Overall Completion Rate", style: 11 },
      { type: "number", value: overallRate, style: 10 },
    ],
    [],
    [{ type: "string", value: "Monthly Trend", style: 2 }],
    [
      { type: "string", value: "Month", style: 3 },
      { type: "string", value: "Habits", style: 3 },
      { type: "string", value: "Done", style: 3 },
      { type: "string", value: "Missed", style: 3 },
      { type: "string", value: "Skipped", style: 3 },
      { type: "string", value: "Rate %", style: 3 },
    ],
  ];

  const monthlyStartRow = rows.length + 1; // 1-based Excel row of first month
  for (const ms of monthSummaries) {
    rows.push([
      { type: "string", value: ms.sheetName, style: 8 },
      { type: "number", value: ms.habitCount, style: 9 },
      { type: "number", value: ms.done, style: 9 },
      { type: "number", value: ms.missed, style: 9 },
      { type: "number", value: ms.skipped, style: 9 },
      { type: "number", value: ms.rate, style: 10 },
    ]);
  }
  const monthlyEndRow = rows.length;

  rows.push([], [{ type: "string", value: "Habit Leaderboard", style: 2 }], [
    { type: "string", value: "Habit", style: 3 },
    { type: "string", value: "Category", style: 3 },
    { type: "string", value: "Done", style: 3 },
    { type: "string", value: "Missed", style: 3 },
    { type: "string", value: "Skipped", style: 3 },
    { type: "string", value: "Rate %", style: 3 },
    { type: "string", value: "Best Streak", style: 3 },
  ]);

  const habitStats = scopedHabits
    .map((habit) => {
      const logMap = logsByHabit.get(habit.id) ?? new Map<string, HabitLogStatus>();
      let done = 0;
      let missed = 0;
      let skipped = 0;
      for (const st of logMap.values()) {
        if (st === "done") done += 1;
        else if (st === "missed") missed += 1;
        else if (st === "skipped") skipped += 1;
      }
      const denom = done + missed;
      const rate = denom > 0 ? Number((done / denom).toFixed(4)) : 0;
      const streak = computeHabitStreaks(
        {
          id: habit.id,
          title: habit.title,
          cadenceType: habit.cadenceType,
          scheduledDays: parseScheduledDaysJson(habit.scheduledDaysJson),
          weeklyTargetCount: habit.weeklyTargetCount ?? null,
          startDate: habit.startDate,
        },
        logMap,
        data.todayDateKey,
        data.weekStartsOn
      );
      return {
        title: sanitizeSpreadsheetText(habit.title),
        category: sanitizeSpreadsheetText(habit.category ?? "General"),
        done,
        missed,
        skipped,
        rate,
        bestStreak: streak.bestStreak,
      };
    })
    .sort((a, b) => b.rate - a.rate || b.done - a.done || a.title.localeCompare(b.title));

  const habitStartRow = rows.length + 1;
  for (const stat of habitStats) {
    rows.push([
      { type: "string", value: stat.title, style: 8 },
      { type: "string", value: stat.category, style: 8 },
      { type: "number", value: stat.done, style: 9 },
      { type: "number", value: stat.missed, style: 9 },
      { type: "number", value: stat.skipped, style: 9 },
      { type: "number", value: stat.rate, style: 10 },
      { type: "number", value: stat.bestStreak, style: 9 },
    ]);
  }
  const habitEndRow = rows.length;

  if (missReasonCounts.size > 0) {
    rows.push([], [{ type: "string", value: "Miss Reasons Breakdown", style: 2 }], [
      { type: "string", value: "Reason", style: 3 },
      { type: "string", value: "Count", style: 3 },
    ]);
    const sortedReasons = Array.from(missReasonCounts.entries()).sort(
      (a, b) => b[1] - a[1]
    );
    for (const [reason, count] of sortedReasons) {
      rows.push([
        { type: "string", value: MISS_REASON_LABELS[reason] ?? reason, style: 8 },
        { type: "number", value: count, style: 9 },
      ]);
    }
  }

  const charts: XlsxChartSpec[] = [];
  if (includeCharts) {
    if (monthSummaries.length > 0 && totalDone + totalMissed > 0) {
      charts.push({
        kind: "col",
        title: "Monthly Completion Rate",
        categoriesRef: `'Overview'!$A$${monthlyStartRow}:$A$${monthlyEndRow}`,
        series: [
          {
            name: "Completion %",
            valuesRef: `'Overview'!$F$${monthlyStartRow}:$F$${monthlyEndRow}`,
            colorHex: "2E6B4E",
          },
        ],
        percentAxis: true,
        anchor: { fromCol: 8, fromRow: 2, toCol: 16, toRow: 17 },
      });
    }

    if (habitStats.length > 0 && totalDone + totalMissed > 0) {
      const chartHabitEnd = Math.min(habitEndRow, habitStartRow + 11);
      charts.push({
        kind: "bar",
        title: "Top Habits by Completion Rate",
        categoriesRef: `'Overview'!$A$${habitStartRow}:$A$${chartHabitEnd}`,
        series: [
          {
            name: "Completion %",
            valuesRef: `'Overview'!$F$${habitStartRow}:$F$${chartHabitEnd}`,
            colorHex: "3B5B8A",
          },
        ],
        percentAxis: true,
        anchor: { fromCol: 8, fromRow: 19, toCol: 16, toRow: 35 },
      });
    }
  }

  return {
    name: "Overview",
    rows,
    colWidths: [28, 16, 10, 10, 10, 11, 12],
    rowHeights: { 0: 28, 11: 22 },
    charts,
  };
}

function buildCatalogWorksheet(habits: HabitRecord[]): XlsxSheetSpec {
  // Column layout matches BulkImportHabitsDialog (`title,category,cadence,preferredTime,startDate`)
  const rows: XlsxCellInput[][] = [
    [
      { type: "string", value: "title", style: 3 },
      { type: "string", value: "category", style: 3 },
      { type: "string", value: "cadence", style: 3 },
      { type: "string", value: "preferredTime", style: 3 },
      { type: "string", value: "startDate", style: 3 },
      { type: "string", value: "status", style: 3 },
      { type: "string", value: "energyNeed", style: 3 },
      { type: "string", value: "place", style: 3 },
    ],
  ];

  for (const habit of habits) {
    rows.push([
      { type: "string", value: sanitizeSpreadsheetText(habit.title), style: 8 },
      { type: "string", value: sanitizeSpreadsheetText(habit.category ?? ""), style: 8 },
      { type: "string", value: formatCadenceForCatalog(habit), style: 8 },
      { type: "string", value: habit.preferredTime ?? "", style: 7 },
      { type: "string", value: habit.startDate, style: 7 },
      { type: "string", value: habit.isArchived ? "archived" : "active", style: 7 },
      { type: "string", value: habit.energyNeed, style: 7 },
      { type: "string", value: habit.place, style: 7 },
    ]);
  }

  return {
    name: "Habits Catalog",
    rows,
    colWidths: [30, 16, 16, 14, 13, 11, 12, 12],
    rowHeights: { 0: 24 },
    freezePane: { col: 0, row: 1 },
  };
}

/**
 * Generates either a multi-sheet `.xlsx` workbook (1 sheet per month matching
 * Folio's History Importer + optional Overview analytics & native Excel charts +
 * Habits Catalog) OR a UTF-8 BOM `.csv` file (`history`, `matrix`, or `catalog`).
 */
export function buildHabitExport(
  data: HabitExportSourceData,
  options: HabitExportOptions
): HabitExportResult {
  const months = collectExportMonths(data, options);
  const monthSet = new Set(months);

  const habitById = new Map(data.habits.map((h) => [h.id, h]));
  const scopedLogs = data.logs
    .filter((log) => monthSet.has(log.dateKey.slice(0, 7)) && habitById.has(log.habitId))
    .sort(
      (a, b) =>
        a.dateKey.localeCompare(b.dateKey) ||
        (habitById.get(a.habitId)?.title ?? "").localeCompare(
          habitById.get(b.habitId)?.title ?? ""
        )
    );

  const scopeSlug =
    options.scope === "month"
      ? months[0] ?? data.todayDateKey.slice(0, 7)
      : options.scope === "year"
        ? options.year ?? data.todayDateKey.slice(0, 4)
        : "all-history";
  const scopeLabel =
    options.scope === "month"
      ? formatMonthSheetName(months[0] ?? data.todayDateKey.slice(0, 7))
      : options.scope === "year"
        ? `Year ${options.year ?? data.todayDateKey.slice(0, 4)}`
        : months.length > 1
          ? `${formatMonthSheetName(months[0]!)} – ${formatMonthSheetName(months[months.length - 1]!)}`
          : formatMonthSheetName(months[0]!);

  if (options.format === "csv") {
    const layout: HabitCsvLayout = options.csvLayout ?? "history";
    const lines: string[] = [];

    if (layout === "catalog") {
      lines.push("title,category,cadence,preferredTime,startDate,status");
      for (const habit of data.habits) {
        lines.push(
          toCsvRow([
            habit.title,
            habit.category ?? "",
            formatCadenceForCatalog(habit),
            habit.preferredTime ?? "",
            habit.startDate,
            habit.isArchived ? "archived" : "active",
          ])
        );
      }
    } else if (layout === "matrix") {
      const targetMonth = months[months.length - 1] ?? data.todayDateKey.slice(0, 7);
      const daysInMonth = getDaysInYearMonth(targetMonth);
      const monthLogs = scopedLogs.filter((l) =>
        l.dateKey.startsWith(`${targetMonth}-`)
      );
      const monthHabits = resolveHabitsForMonth(
        targetMonth,
        data.habits,
        data.monthRosters,
        monthLogs
      );
      const statusMap = new Map<string, HabitLogStatus>(
        monthLogs.map((l) => [`${l.habitId}|${l.dateKey}`, l.status])
      );

      const header = ["Habit"];
      for (let day = 1; day <= daysInMonth; day++) {
        const dk = `${targetMonth}-${String(day).padStart(2, "0")}`;
        header.push(`${day} ${WEEKDAY_SHORT[getDayOfWeekFromDateKey(dk)] ?? ""}`);
      }
      header.push("Done", "Missed", "Skipped", "Rate %");
      lines.push(toCsvRow(header));

      for (const habit of monthHabits) {
        let done = 0;
        let missed = 0;
        let skipped = 0;
        const cells = [habit.title];
        for (let day = 1; day <= daysInMonth; day++) {
          const dk = `${targetMonth}-${String(day).padStart(2, "0")}`;
          const st = statusMap.get(`${habit.id}|${dk}`);
          if (st === "done") done += 1;
          else if (st === "missed") missed += 1;
          else if (st === "skipped") skipped += 1;
          cells.push(st ? STATUS_SYMBOL[st] : "");
        }
        const denom = done + missed;
        cells.push(
          String(done),
          String(missed),
          String(skipped),
          denom > 0 ? `${Math.round((done / denom) * 100)}%` : "0%"
        );
        lines.push(toCsvRow(cells));
      }
    } else {
      // Round-trippable long-form history CSV (`Habit,Date,Status` + metadata)
      lines.push("Habit,Date,Status,Category,MissReason,Note");
      for (const log of scopedLogs) {
        const habit = habitById.get(log.habitId);
        if (!habit) continue;
        lines.push(
          toCsvRow([
            habit.title,
            log.dateKey,
            STATUS_SYMBOL[log.status],
            habit.category ?? "",
            log.missReason ?? "",
            log.note ?? "",
          ])
        );
      }
    }

    // Prefix UTF-8 BOM so Excel/Numbers renders ✔/✗/⚠ cleanly on double-click
    const csvString = `\uFEFF${lines.join("\r\n")}\r\n`;
    return {
      filename: `folio-habits-${scopeSlug}-${layout}.csv`,
      contentType: "text/csv; charset=utf-8",
      bytes: new TextEncoder().encode(csvString),
      monthsExported: months,
      habitCount: data.habits.length,
      logCount: scopedLogs.length,
    };
  }

  // Multi-sheet Excel (.xlsx) workbook
  const includeAnalytics = options.includeAnalytics ?? true;
  const includeCharts = options.includeCharts ?? true;

  const logsByMonth = new Map<string, HabitLogRecord[]>();
  for (const log of scopedLogs) {
    const ym = log.dateKey.slice(0, 7);
    const list = logsByMonth.get(ym);
    if (list) list.push(log);
    else logsByMonth.set(ym, [log]);
  }

  const monthSheets: XlsxSheetSpec[] = [];
  const monthSummaries: MonthExportSummary[] = [];
  const exportedHabitIds = new Set<string>();

  for (const ym of months) {
    const mLogs = logsByMonth.get(ym) ?? [];
    const mHabits = resolveHabitsForMonth(ym, data.habits, data.monthRosters, mLogs);
    for (const h of mHabits) exportedHabitIds.add(h.id);
    const built = buildMonthWorksheet(ym, mHabits, mLogs, includeCharts);
    monthSheets.push(built.sheet);
    monthSummaries.push(built.summary);
  }

  const scopedHabits =
    exportedHabitIds.size > 0
      ? data.habits.filter((h) => exportedHabitIds.has(h.id))
      : data.habits;

  const sheets: XlsxSheetSpec[] = [];
  if (includeAnalytics) {
    sheets.push(
      buildOverviewWorksheet({
        data,
        monthSummaries,
        scopedLogs,
        scopedHabits,
        scopeLabel,
        includeCharts,
      })
    );
  }
  sheets.push(...monthSheets);
  if (includeAnalytics) {
    sheets.push(buildCatalogWorksheet(data.habits));
  }

  const bytes = buildXlsxWorkbook({
    creator: "Folio Habit Tracker",
    sheets,
  });

  return {
    filename: `folio-habits-${scopeSlug}.xlsx`,
    contentType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    bytes,
    monthsExported: months,
    habitCount: scopedHabits.length,
    logCount: scopedLogs.length,
  };
}
