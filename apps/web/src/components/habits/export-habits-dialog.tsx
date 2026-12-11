"use client";

import { useState } from "react";
import {
  BarChart3,
  CheckCircle2,
  Download,
  Loader2,
} from "lucide-react";
import { toast } from "sonner";
import type {
  HabitCsvLayout,
  HabitExportFormat,
  HabitExportScope,
} from "@repo/core/domain/habit-export";
import { AgentSwitch, AgentTabs } from "@/components/ui-agent";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export interface ExportHabitsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Currently viewed YYYY-MM month on /app/habits */
  currentYearMonth: string;
  currentMonthLabel: string;
  habitCount: number;
}

export function ExportHabitsDialog({
  open,
  onOpenChange,
  currentYearMonth,
  currentMonthLabel,
  habitCount,
}: ExportHabitsDialogProps) {
  const activeYear = currentYearMonth.slice(0, 4);
  const [format, setFormat] = useState<HabitExportFormat>("xlsx");
  const [scope, setScope] = useState<HabitExportScope>("all");
  const [csvLayout, setCsvLayout] = useState<HabitCsvLayout>("history");
  const [includeAnalytics, setIncludeAnalytics] = useState(true);
  const [includeCharts, setIncludeCharts] = useState(true);
  const [isExporting, setIsExporting] = useState(false);

  const effectiveScope: HabitExportScope =
    format === "csv" && csvLayout === "matrix" ? "month" : scope;

  const previewFilename = (() => {
    const scopeSlug =
      effectiveScope === "month"
        ? currentYearMonth
        : effectiveScope === "year"
          ? activeYear
          : "all-history";
    return format === "xlsx"
      ? `folio-habits-${scopeSlug}.xlsx`
      : `folio-habits-${scopeSlug}-${csvLayout}.csv`;
  })();

  const handleDownload = async () => {
    setIsExporting(true);
    try {
      const params = new URLSearchParams();
      params.set("format", format);
      params.set("scope", effectiveScope);
      if (effectiveScope === "year") params.set("year", activeYear);
      if (effectiveScope === "month") params.set("month", currentYearMonth);
      if (format === "csv") {
        params.set("csvLayout", csvLayout);
      } else {
        params.set("includeAnalytics", includeAnalytics ? "1" : "0");
        params.set("includeCharts", includeCharts ? "1" : "0");
      }

      const response = await fetch(
        `/api/workspace/habits/export?${params.toString()}`,
        {
          method: "GET",
          credentials: "include",
          cache: "no-store",
        }
      );

      if (!response.ok) {
        const contentType = response.headers.get("content-type") ?? "";
        const errJson = contentType.includes("application/json")
          ? ((await response.json()) as { error?: { message?: string } })
          : null;
        throw new Error(
          errJson?.error?.message ?? `Export failed (${response.status}).`
        );
      }

      const blob = await response.blob();
      const disposition = response.headers.get("content-disposition") ?? "";
      const filenameMatch = disposition.match(/filename="([^"]+)"/);
      const filename = filenameMatch?.[1] ?? previewFilename;

      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5_000);

      const monthsHeader = response.headers.get("x-folio-export-months");
      const logsHeader = response.headers.get("x-folio-export-logs");
      toast.success(
        `Exported ${filename}${monthsHeader ? ` (${monthsHeader} ${monthsHeader === "1" ? "month" : "months"}, ${logsHeader ?? "0"} marks)` : ""}.`
      );
      onOpenChange(false);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not export habits."
      );
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="border-border bg-card sm:max-w-md">
        <DialogHeader className="space-y-1">
          <div className="flex items-center gap-2">
            <DialogTitle className="text-sm font-semibold tracking-tight text-foreground">
              Export Habit Data
            </DialogTitle>
            <Badge
              variant="outline"
              className="border-done/35 bg-done/10 text-[10px] font-normal text-done"
            >
              Re-import ready
            </Badge>
          </div>
          <DialogDescription className="text-xs leading-relaxed text-muted-foreground">
            Download a multi-sheet Excel workbook (one tab per month matching
            your imported spreadsheets, plus analytics &amp; charts) or a plain
            CSV backup.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3.5 py-1">
          <div className="space-y-1.5">
            <span className="text-xs font-medium text-foreground">Format</span>
            <AgentTabs
              ariaLabel="Export file format"
              value={format}
              onValueChange={(value) => {
                if (value === "xlsx" || value === "csv") setFormat(value);
              }}
              listClassName="w-full grid grid-cols-2"
              tabClassName="w-full justify-center gap-1.5"
              tabs={[
                { value: "xlsx", label: "Excel (.xlsx)" },
                { value: "csv", label: "CSV (.csv)" },
              ]}
            />
          </div>

          <div className="space-y-1.5">
            <span className="text-xs font-medium text-foreground">
              Date Scope
            </span>
            <AgentTabs
              ariaLabel="Export date scope"
              value={effectiveScope}
              onValueChange={(value) => {
                if (value === "all" || value === "year" || value === "month") {
                  setScope(value);
                }
              }}
              listClassName="w-full grid grid-cols-3"
              tabClassName="w-full justify-center text-xs"
              tabs={[
                { value: "all", label: "All History" },
                { value: "year", label: `Year ${activeYear}` },
                { value: "month", label: currentMonthLabel.split(" ")[0] ?? currentYearMonth },
              ]}
            />
          </div>

          {format === "xlsx" ? (
            <div className="space-y-2">
              <AgentSwitch
                label="Overview & Habits Catalog sheets"
                description="Adds a summary KPI tab, monthly trends, habit leaderboard, miss reasons, and a full catalog tab."
                checked={includeAnalytics}
                onCheckedChange={setIncludeAnalytics}
                className="bg-background"
              />
              <AgentSwitch
                label="Native Excel charts & daily graphs"
                description="Embeds live monthly completion, top-habit bar charts, and per-month daily completion charts."
                checked={includeCharts}
                onCheckedChange={setIncludeCharts}
                className="bg-background"
              />
            </div>
          ) : (
            <div className="space-y-1.5">
              <span className="text-xs font-medium text-foreground">
                CSV Layout
              </span>
              <AgentTabs
                ariaLabel="CSV layout"
                value={csvLayout}
                onValueChange={(value) => {
                  if (
                    value === "history" ||
                    value === "matrix" ||
                    value === "catalog"
                  ) {
                    setCsvLayout(value);
                  }
                }}
                listClassName="w-full grid grid-cols-3"
                tabClassName="w-full justify-center text-xs"
                tabs={[
                  { value: "history", label: "History Log" },
                  { value: "matrix", label: "Month Grid" },
                  { value: "catalog", label: "Definitions" },
                ]}
              />
              <p className="text-[11px] text-muted-foreground">
                {csvLayout === "history"
                  ? "Long-form Habit, Date, Status (✔/✗/⚠) rows — imports directly back via Import History."
                  : csvLayout === "matrix"
                    ? `Wide 1–31 calendar grid for ${currentMonthLabel} — mirrors your spreadsheet tracker.`
                    : "Habit definitions (title, category, cadence, preferredTime, startDate) for Bulk Import."}
              </p>
            </div>
          )}

          <div className="rounded-md border border-border bg-background px-3 py-2 text-[11px] text-muted-foreground space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                {format === "xlsx" && includeCharts ? (
                  <BarChart3 className="size-3.5 text-done" aria-hidden="true" />
                ) : (
                  <CheckCircle2 className="size-3.5 text-done" aria-hidden="true" />
                )}
                File preview
              </span>
              <span className="mono-tabular text-[10px] text-muted-foreground">
                {habitCount} {habitCount === 1 ? "habit" : "habits"}
              </span>
            </div>
            <p className="mono-tabular truncate text-foreground">
              {previewFilename}
            </p>
            <p className="text-[10px] text-muted-foreground">
              {format === "xlsx"
                ? "Each month exports to its own worksheet tab (e.g. Nov 2026, Dec 2026) with live COUNTIF totals and formula-injection protection."
                : "UTF-8 with BOM so checkmarks (✔ ✗ ⚠) render cleanly in Excel, Google Sheets, and Apple Numbers."}
            </p>
          </div>
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={isExporting}
            onClick={() => onOpenChange(false)}
            className="mira-row border-border bg-background text-xs"
          >
            Cancel
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={isExporting}
            onClick={handleDownload}
            data-testid="confirm-export-habits-btn"
            className="mira-row gap-1.5 text-xs"
          >
            {isExporting ? (
              <>
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                Building file…
              </>
            ) : (
              <>
                <Download className="size-3.5" aria-hidden="true" />
                Download {format === "xlsx" ? "Excel" : "CSV"}
              </>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
