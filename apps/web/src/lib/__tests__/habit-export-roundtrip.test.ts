import { describe, expect, it } from "vitest";
import readXlsxFile from "read-excel-file/node";
import type { HabitLogRecord, HabitRecord } from "@repo/db/schema";
import { buildHabitExport } from "@repo/core/domain/habit-export";
import { parseHabitHistoryImport } from "@repo/core/domain/habit-import";
import { worksheetSheetsToHistoryImport } from "../spreadsheet-import";

describe("Habit Excel (.xlsx) Export -> read-excel-file -> Folio History Importer Round-Trip", () => {
  it("parses every exported monthly worksheet back cleanly via read-excel-file and skips Overview, Habits Catalog, and summary rows", async () => {
    const habits: HabitRecord[] = [
      {
        id: "h1",
        userId: "u1",
        title: "Morning Run",
        description: null,
        category: "Fitness",
        cadenceType: "daily",
        scheduledDaysJson: "[]",
        weeklyTargetCount: null,
        startDate: "2026-10-01",
        preferredTime: "06:30",
        energyNeed: "high",
        place: "anywhere",
        tagsJson: "[]",
        linkedProjectId: null,
        autoSyncDailyTask: false,
        position: "a",
        isArchived: false,
        createdAt: 1_790_000_000_000,
        updatedAt: 1_790_000_000_000,
      },
      {
        id: "h2",
        userId: "u1",
        title: "Deep Work Block",
        description: null,
        category: "Focus",
        cadenceType: "daily",
        scheduledDaysJson: "[]",
        weeklyTargetCount: null,
        startDate: "2026-10-01",
        preferredTime: "09:00",
        energyNeed: "high",
        place: "work",
        tagsJson: "[]",
        linkedProjectId: null,
        autoSyncDailyTask: false,
        position: "b",
        isArchived: false,
        createdAt: 1_790_000_000_000,
        updatedAt: 1_790_000_000_000,
      },
    ];

    const logs: HabitLogRecord[] = [
      {
        id: "l1",
        habitId: "h1",
        userId: "u1",
        dateKey: "2026-10-01",
        status: "done",
        note: null,
        missReason: null,
        source: "manual",
        loggedAt: 1_790_000_000_000,
        isBackfilledLate: false,
      },
      {
        id: "l2",
        habitId: "h1",
        userId: "u1",
        dateKey: "2026-10-05",
        status: "missed",
        note: null,
        missReason: "work",
        source: "manual",
        loggedAt: 1_790_000_000_000,
        isBackfilledLate: false,
      },
      {
        id: "l3",
        habitId: "h2",
        userId: "u1",
        dateKey: "2026-10-01",
        status: "skipped",
        note: null,
        missReason: null,
        source: "manual",
        loggedAt: 1_790_000_000_000,
        isBackfilledLate: false,
      },
      {
        id: "l4",
        habitId: "h1",
        userId: "u1",
        dateKey: "2026-11-03",
        status: "done",
        note: null,
        missReason: null,
        source: "manual",
        loggedAt: 1_790_000_000_000,
        isBackfilledLate: false,
      },
      {
        id: "l5",
        habitId: "h2",
        userId: "u1",
        dateKey: "2026-11-04",
        status: "done",
        note: null,
        missReason: null,
        source: "manual",
        loggedAt: 1_790_000_000_000,
        isBackfilledLate: false,
      },
    ];

    const exported = buildHabitExport(
      {
        habits,
        logs,
        monthRosters: new Map([
          ["2026-10", new Set(["h1", "h2"])],
          ["2026-11", new Set(["h1", "h2"])],
        ]),
        timezone: "UTC",
        todayDateKey: "2026-11-20",
        weekStartsOn: 1,
      },
      {
        format: "xlsx",
        scope: "all",
        includeAnalytics: true,
        includeCharts: true,
      }
    );

    const buffer = Buffer.from(exported.bytes);
    const sheets = await readXlsxFile(buffer);
    const sheetNames = sheets.map((s) => s.sheet);
    expect(sheetNames).toEqual([
      "Overview",
      "Oct 2026",
      "Nov 2026",
      "Habits Catalog",
    ]);

    const converted = worksheetSheetsToHistoryImport(sheets, {
      defaultYear: 2026,
      maxMonth: "2026-11",
    });

    const parsed = parseHabitHistoryImport(converted.csv, {
      todayDateKey: "2026-11-20",
    });

    expect(parsed.error).toBeUndefined();
    expect(parsed.rows).toEqual([
      { title: "Deep Work Block", dateKey: "2026-10-01", status: "skipped" },
      { title: "Morning Run", dateKey: "2026-10-01", status: "done" },
      { title: "Morning Run", dateKey: "2026-10-05", status: "missed" },
      { title: "Morning Run", dateKey: "2026-11-03", status: "done" },
      { title: "Deep Work Block", dateKey: "2026-11-04", status: "done" },
    ]);
    expect(converted.monthRosters).toEqual([
      { month: "2026-10", titles: ["Morning Run", "Deep Work Block"] },
      { month: "2026-11", titles: ["Morning Run", "Deep Work Block"] },
    ]);
  });
});
