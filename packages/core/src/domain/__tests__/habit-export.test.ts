import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { HabitLogRecord, HabitRecord } from "@repo/db/schema";
import { parseBulkHabitImport } from "../habit-analytics";
import {
  buildHabitExport,
  formatMonthSheetName,
  sanitizeSpreadsheetText,
} from "../habit-export";
import { parseHabitHistoryImport } from "../habit-import";

function unzipEntries(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder();
  const entries = new Map<string, string>();
  let offset = 0;

  while (offset + 30 <= bytes.length) {
    const sig = view.getUint32(offset, true);
    if (sig !== 0x04034b50) break;
    const compMethod = view.getUint16(offset + 8, true);
    const compSize = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
    const dataStart = nameStart + nameLen + extraLen;
    const raw = bytes.subarray(dataStart, dataStart + compSize);
    const content = compMethod === 8 ? inflateRawSync(raw) : raw;
    entries.set(name, decoder.decode(content));
    offset = dataStart + compSize;
  }
  return entries;
}

function makeHabit(overrides: Partial<HabitRecord> & { id: string; title: string }): HabitRecord {
  return {
    userId: "user-1",
    description: null,
    category: "Health",
    cadenceType: "daily",
    scheduledDaysJson: "[]",
    weeklyTargetCount: null,
    startDate: "2026-10-01",
    preferredTime: "07:00",
    energyNeed: "medium",
    place: "home",
    tagsJson: "[]",
    linkedProjectId: null,
    autoSyncDailyTask: false,
    position: "a",
    isArchived: false,
    createdAt: 1_790_000_000_000,
    updatedAt: 1_790_000_000_000,
    ...overrides,
  };
}

function makeLog(
  habitId: string,
  dateKey: string,
  status: "done" | "missed" | "skipped",
  extra: Partial<HabitLogRecord> = {}
): HabitLogRecord {
  return {
    id: `${habitId}-${dateKey}`,
    habitId,
    userId: "user-1",
    dateKey,
    status,
    note: null,
    missReason: null,
    source: "manual",
    loggedAt: 1_790_000_000_000,
    isBackfilledLate: false,
    ...extra,
  };
}

describe("habit-export (multi-sheet .xlsx with native OOXML charts & CSV)", () => {
  const habits: HabitRecord[] = [
    makeHabit({ id: "h1", title: "Wake up by 5am", position: "a", category: "Morning" }),
    makeHabit({ id: "h2", title: "Read 20 pages", position: "b", category: "Learning" }),
    makeHabit({
      id: "h3",
      title: "=HYPERLINK(\"http://evil\",\"Formula Test\")",
      position: "c",
      category: "Security",
    }),
  ];

  const logs: HabitLogRecord[] = [
    makeLog("h1", "2026-10-01", "done"),
    makeLog("h1", "2026-10-02", "missed", { missReason: "tired" }),
    makeLog("h2", "2026-10-01", "done"),
    makeLog("h2", "2026-10-02", "skipped"),
    makeLog("h1", "2026-11-01", "done"),
    makeLog("h1", "2026-11-02", "done"),
    makeLog("h3", "2026-11-01", "done"),
  ];

  const monthRosters = new Map<string, Set<string>>([
    ["2026-10", new Set(["h1", "h2"])],
    ["2026-11", new Set(["h1", "h3"])],
  ]);

  const source = {
    habits,
    logs,
    monthRosters,
    timezone: "UTC",
    todayDateKey: "2026-11-15",
    weekStartsOn: 1 as const,
  };

  it("neutralizes spreadsheet formula injection prefixes (CWE-1236)", () => {
    expect(sanitizeSpreadsheetText("=SUM(A1:A5)")).toBe("'=SUM(A1:A5)");
    expect(sanitizeSpreadsheetText("+1234")).toBe("'+1234");
    expect(sanitizeSpreadsheetText("-cmd")).toBe("'-cmd");
    expect(sanitizeSpreadsheetText("@foo")).toBe("'@foo");
    expect(sanitizeSpreadsheetText("Morning Run")).toBe("Morning Run");
  });

  it("builds a valid multi-sheet .xlsx workbook with Overview, per-month sheets, Habits Catalog, formulas, and native charts", () => {
    const exported = buildHabitExport(source, {
      format: "xlsx",
      scope: "all",
      includeAnalytics: true,
      includeCharts: true,
    });

    expect(exported.filename).toBe("folio-habits-all-history.xlsx");
    expect(exported.monthsExported).toEqual(["2026-10", "2026-11"]);
    // ZIP magic bytes PK\x03\x04
    expect(exported.bytes[0]).toBe(0x50);
    expect(exported.bytes[1]).toBe(0x4b);
    expect(exported.bytes[2]).toBe(0x03);
    expect(exported.bytes[3]).toBe(0x04);

    const files = unzipEntries(exported.bytes);
    const workbookXml = files.get("xl/workbook.xml") ?? "";
    expect(workbookXml).toContain('name="Overview"');
    expect(workbookXml).toContain(`name="${formatMonthSheetName("2026-10")}"`);
    expect(workbookXml).toContain(`name="${formatMonthSheetName("2026-11")}"`);
    expect(workbookXml).toContain('name="Habits Catalog"');

    // Native OOXML charts + drawings present
    expect(files.has("xl/charts/chart1.xml")).toBe(true);
    expect(files.has("xl/drawings/drawing1.xml")).toBe(true);
    expect(files.get("xl/charts/chart1.xml")).toContain("Monthly Completion Rate");
    expect(files.get("[Content_Types].xml")).toContain("drawingml.chart+xml");

    // Month sheet contains COUNTIF formulas, Daily Total summary row, and XML-escaped neutralized title
    const novSheetXml = files.get("xl/worksheets/sheet3.xml") ?? "";
    expect(novSheetXml).toContain("COUNTIF(");
    expect(novSheetXml).toContain("Daily Total");
    expect(novSheetXml).toContain("Completion Rate");
    expect(novSheetXml).toContain("&apos;=HYPERLINK(");
  });

  it("exports UTF-8 BOM history CSV, single-month matrix CSV, and catalog CSV cleanly round-tripping through parsers", () => {
    const historyCsv = buildHabitExport(source, {
      format: "csv",
      scope: "all",
      csvLayout: "history",
    });
    // Verify raw UTF-8 BOM bytes (EF BB BF) so Excel opens ✔/✗/⚠ without mojibake
    expect(Array.from(historyCsv.bytes.subarray(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const historyText = new TextDecoder("utf-8", { ignoreBOM: true }).decode(historyCsv.bytes);
    expect(historyText.startsWith("\uFEFF")).toBe(true);
    expect(historyText).toContain("\"'=HYPERLINK(");

    const parsedHistory = parseHabitHistoryImport(historyText.replace(/^\uFEFF/, ""), {
      todayDateKey: "2026-11-15",
    });
    expect(parsedHistory.error).toBeUndefined();
    expect(parsedHistory.rows).toHaveLength(logs.length);

    const matrixCsv = buildHabitExport(source, {
      format: "csv",
      scope: "month",
      month: "2026-10",
      csvLayout: "matrix",
    });
    const matrixText = new TextDecoder().decode(matrixCsv.bytes).replace(/^\uFEFF/, "");
    const parsedMatrix = parseHabitHistoryImport(matrixText, {
      month: "2026-10",
      todayDateKey: "2026-11-15",
    });
    expect(parsedMatrix.error).toBeUndefined();
    expect(parsedMatrix.rows).toHaveLength(4);

    const catalogCsv = buildHabitExport(source, {
      format: "csv",
      scope: "all",
      csvLayout: "catalog",
    });
    const catalogText = new TextDecoder().decode(catalogCsv.bytes).replace(/^\uFEFF/, "");
    const parsedCatalog = parseBulkHabitImport(catalogText);
    expect(parsedCatalog.rows).toHaveLength(3);
  });
});
