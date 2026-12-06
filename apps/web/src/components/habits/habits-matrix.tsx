"use client";

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  Check,
  Clock,
  Flame,
  Link2,
  Minus,
  Repeat2,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { LinkedHabitTaskSummary } from "@repo/core/dal/habits";
import type {
  HabitLogRecord,
  HabitLogStatus,
  HabitRecord,
} from "@repo/db/schema";
import {
  isHabitScheduledOnDate,
  parseScheduledDaysJson,
  type HabitRowSummary,
  type MonthCalendar,
} from "@repo/core/domain/habit-analytics";
import type { MissReason } from "@repo/core/domain/habit-metadata";

const MISS_REASON_CHIPS: ReadonlyArray<{
  reason: MissReason;
  label: string;
}> = [
  { reason: "tired", label: "Tired" },
  { reason: "work", label: "Work" },
  { reason: "travel", label: "Travel" },
  { reason: "forgot", label: "Forgot" },
  { reason: "sick", label: "Sick" },
  { reason: "low_motivation", label: "Low drive" },
  { reason: "other", label: "Other" },
];

interface MissPromptState {
  habitId: string;
  dateKey: string;
  x: number;
  y: number;
  above: boolean;
}

interface HabitsMatrixProps {
  calendar: MonthCalendar;
  todayDateKey: string;
  habits: HabitRecord[];
  logsByKey: Record<string, HabitLogRecord>;
  linkedTaskByKey?: Record<string, LinkedHabitTaskSummary>;
  summaryByHabitId: Record<string, HabitRowSummary>;
  readOnly?: boolean;
  onCycleLog?: (
    habit: HabitRecord,
    dateKey: string,
    nextStatus: HabitLogStatus | null
  ) => void;
  onSaveCellDetail?: (
    habit: HabitRecord,
    dateKey: string,
    status: HabitLogStatus | null,
    note: string | null
  ) => void;
  onInspectHabit?: (habit: HabitRecord) => void;
  onOpenDay?: (dateKey: string) => void;
  missReasonPromptEnabled?: boolean;
  onSetMissReason?: (input: {
    habitId: string;
    dateKey: string;
    reason: MissReason;
  }) => void;
}

const WEEKDAY_TINY = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"] as const;

function nextCycleStatus(
  current: HabitLogStatus | null
): HabitLogStatus | null {
  if (current === null) return "done";
  if (current === "done") return "missed";
  if (current === "missed") return "skipped";
  return null;
}

function formatCadenceTag(habit: HabitRecord): string {
  if (habit.cadenceType === "daily") return "Daily";
  if (habit.cadenceType === "weekly_target") {
    return `${habit.weeklyTargetCount ?? 3}×/wk`;
  }
  const days = parseScheduledDaysJson(habit.scheduledDaysJson);
  if (days.length === 5 && days.join(",") === "1,2,3,4,5") {
    return "Mon–Fri";
  }
  if (days.length === 2 && days.join(",") === "0,6") {
    return "Wknd";
  }
  return days.map((d) => WEEKDAY_TINY[d] ?? "").join(" ");
}

function CellNotePopoverBody({
  habit,
  dateKey,
  initialStatus,
  initialNote,
  isBackfilledLate,
  linkedTask,
  onSave,
  onClose,
}: {
  habit: HabitRecord;
  dateKey: string;
  initialStatus: HabitLogStatus | null;
  initialNote: string;
  isBackfilledLate: boolean;
  linkedTask: LinkedHabitTaskSummary | null;
  onSave: (status: HabitLogStatus | null, note: string | null) => void;
  onClose: () => void;
}) {
  const [status, setStatus] = useState<HabitLogStatus | null>(
    initialStatus ?? "done"
  );
  const [note, setNote] = useState(initialNote);

  const handleSave = () => {
    onSave(status, note.trim() || null);
    onClose();
  };

  return (
    <div className="space-y-3">
      <div className="space-y-0.5">
        <p className="truncate text-xs font-semibold text-foreground">
          {habit.title}
        </p>
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
          <span className="mono-tabular">{dateKey}</span>
          {isBackfilledLate ? (
            <span className="inline-flex items-center gap-1 rounded border border-border bg-muted px-1 py-0.5 text-[10px]">
              <Clock className="size-2.5" />
              Backfilled &gt;48h
            </span>
          ) : null}
          {linkedTask ? (
            <span className="inline-flex items-center gap-1 rounded border border-done/35 bg-done/10 px-1 py-0.5 text-[10px] text-done">
              <Link2 className="size-2.5" />
              Task synced
            </span>
          ) : null}
        </div>
      </div>

      <div className="grid grid-cols-4 gap-1">
        {(
          [
            {
              value: "done" as const,
              label: "Done",
              activeClass: "border-done bg-done/15 text-done",
            },
            {
              value: "missed" as const,
              label: "Missed",
              activeClass: "border-overdue bg-overdue/15 text-overdue",
            },
            {
              value: "skipped" as const,
              label: "Skip",
              activeClass: "border-foreground/40 bg-muted text-foreground",
            },
            {
              value: null,
              label: "Clear",
              activeClass: "border-foreground/40 bg-accent text-foreground",
            },
          ] as const
        ).map((opt) => (
          <button
            key={opt.label}
            type="button"
            onClick={() => setStatus(opt.value)}
            className={cn(
              "mira-row rounded border px-1.5 text-[11px] font-medium transition-colors",
              status === opt.value
                ? opt.activeClass
                : "border-border bg-background text-muted-foreground hover:text-foreground"
            )}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {status !== null ? (
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[11px] text-muted-foreground">
            <label htmlFor="cell-micro-note">Micro-note</label>
            <span className="mono-tabular text-[10px]">
              {note.length}/280
            </span>
          </div>
          <Textarea
            id="cell-micro-note"
            rows={3}
            maxLength={280}
            placeholder="Quick context (e.g., 5km tempo run, skipped while traveling)…"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className="bg-background text-xs leading-relaxed"
          />
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground">
          Clearing removes this day&apos;s log and note.
        </p>
      )}

      <div className="flex justify-end gap-1.5">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          onClick={onClose}
          className="h-9 px-2.5 text-xs md:h-7 md:px-2"
        >
          Cancel
        </Button>
        <Button
          type="button"
          size="xs"
          onClick={handleSave}
          className="h-9 px-3 text-xs md:h-7"
        >
          Save
        </Button>
      </div>
    </div>
  );
}

interface FlatCalendarDay {
  dateKey: string;
  isWeekBoundary: boolean;
  isToday: boolean;
  isFuture: boolean;
}

interface HabitMatrixCellProps {
  habit: HabitRecord;
  dateKey: string;
  isWeekBoundary: boolean;
  isToday: boolean;
  isDisabled: boolean;
  isBeforeStart: boolean;
  isFuture: boolean;
  isScheduled: boolean;
  readOnly: boolean;
  status: HabitLogStatus | null;
  note: string | null;
  isLate: boolean;
  onCycle: (
    habit: HabitRecord,
    dateKey: string,
    nextStatus: HabitLogStatus | null,
    anchorEl: HTMLButtonElement
  ) => void;
  onOpenPopover: (
    habit: HabitRecord,
    dateKey: string,
    anchorEl: HTMLButtonElement
  ) => void;
}

const HabitMatrixCell = memo(function HabitMatrixCell({
  habit,
  dateKey,
  isWeekBoundary,
  isToday,
  isDisabled,
  isBeforeStart,
  isFuture,
  isScheduled,
  readOnly,
  status,
  note,
  isLate,
  onCycle,
  onOpenPopover,
}: HabitMatrixCellProps) {
  const hasNote = Boolean(note);

  const tooltipParts = [
    `${habit.title} · ${dateKey}`,
    isBeforeStart
      ? `Starts ${habit.startDate}`
      : isFuture
        ? "Future date"
        : status
          ? status.toUpperCase()
          : isScheduled
            ? "Unlogged (click to mark Done)"
            : "Off-day",
  ];
  if (hasNote && note) {
    tooltipParts.push(`Note: ${note}`);
  }
  if (isLate) {
    tooltipParts.push("Backfilled >48h after date");
  }

  return (
    <td
      className={cn(
        "border-b border-border p-0.5 text-center align-middle",
        isWeekBoundary && "border-l border-border",
        isToday && "bg-reminder/8"
      )}
    >
      <button
        type="button"
        disabled={isDisabled || (readOnly && !hasNote)}
        title={tooltipParts.join(" — ")}
        aria-label={`${habit.title} on ${dateKey}: ${
          isBeforeStart
            ? "before start date"
            : isFuture
              ? "future date"
              : status ?? "unlogged"
        }`}
        data-habit-id={habit.id}
        data-date-key={dateKey}
        data-status={status ?? "unlogged"}
        onClick={(event) => {
          if (isDisabled) return;
          if (readOnly) {
            if (hasNote) onOpenPopover(habit, dateKey, event.currentTarget);
            return;
          }
          if (event.shiftKey) {
            event.preventDefault();
            onOpenPopover(habit, dateKey, event.currentTarget);
            return;
          }
          onCycle(habit, dateKey, nextCycleStatus(status), event.currentTarget);
        }}
        onContextMenu={(event) => {
          if (isDisabled) return;
          if (readOnly) {
            if (hasNote) {
              event.preventDefault();
              onOpenPopover(habit, dateKey, event.currentTarget);
            }
            return;
          }
          event.preventDefault();
          onOpenPopover(habit, dateKey, event.currentTarget);
        }}
        className={cn(
          "relative mx-auto flex min-h-9 min-w-9 items-center justify-center rounded border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-7 md:min-w-7",
          isDisabled
            ? "cursor-not-allowed border-transparent bg-transparent opacity-30"
            : status === "done"
              ? readOnly
                ? "border-done/55 bg-done/15 text-done"
                : "border-done/55 bg-done/15 text-done hover:bg-done/25"
              : status === "missed"
                ? readOnly
                  ? "border-overdue/45 bg-overdue/12 text-overdue"
                  : "border-overdue/45 bg-overdue/12 text-overdue hover:bg-overdue/20"
                : status === "skipped"
                  ? readOnly
                    ? "border-border bg-muted text-muted-foreground"
                    : "border-border bg-muted text-muted-foreground hover:bg-accent"
                  : isScheduled
                    ? readOnly
                      ? "border-border/80 bg-background text-muted-foreground/40"
                      : "border-border/80 bg-background text-muted-foreground/40 hover:border-foreground/35 hover:bg-accent/70"
                    : readOnly
                      ? "border-dashed border-border/50 bg-transparent text-muted-foreground/25"
                      : "border-dashed border-border/50 bg-transparent text-muted-foreground/25 hover:border-border hover:bg-accent/40",
          readOnly && !hasNote && "cursor-default"
        )}
      >
        {status === "done" ? (
          <Check className="size-3.5 stroke-[2.4]" />
        ) : status === "missed" ? (
          <X className="size-3.5 stroke-[2.2]" />
        ) : status === "skipped" ? (
          <Minus className="size-3.5 stroke-[2.2]" />
        ) : !isDisabled && !isScheduled ? (
          <span
            aria-hidden="true"
            className="size-1 rounded-full bg-muted-foreground/30"
          />
        ) : null}

        {/* Tiny corner dot indicating micro-note */}
        {hasNote ? (
          <span
            aria-hidden="true"
            className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-foreground"
          />
        ) : null}

        {/* Subtle muted clock indicator for >48h retroactive backfills */}
        {isLate ? (
          <Clock
            aria-hidden="true"
            className="absolute right-0.5 bottom-0.5 size-2.5 text-muted-foreground/75"
          />
        ) : null}
      </button>
    </td>
  );
});

interface HabitMatrixRowProps {
  habit: HabitRecord;
  flatDays: FlatCalendarDay[];
  logsByKey: Record<string, HabitLogRecord>;
  summary: HabitRowSummary | undefined;
  hasLinkedTask: boolean;
  readOnly: boolean;
  onCycle: (
    habit: HabitRecord,
    dateKey: string,
    nextStatus: HabitLogStatus | null,
    anchorEl: HTMLButtonElement
  ) => void;
  onOpenPopover: (
    habit: HabitRecord,
    dateKey: string,
    anchorEl: HTMLButtonElement
  ) => void;
  onInspectHabit?: (habit: HabitRecord) => void;
}

const HabitMatrixRow = memo(function HabitMatrixRow({
  habit,
  flatDays,
  logsByKey,
  summary,
  hasLinkedTask,
  readOnly,
  onCycle,
  onOpenPopover,
  onInspectHabit,
}: HabitMatrixRowProps) {
  const scheduledDays = useMemo(
    () => parseScheduledDaysJson(habit.scheduledDaysJson),
    [habit.scheduledDaysJson]
  );
  const cadenceTag = useMemo(() => formatCadenceTag(habit), [habit]);
  const pctText =
    summary && summary.completionRate !== null
      ? `${Math.round(summary.completionRate * 100)}%`
      : "—";

  return (
    <tr className="group transition-colors hover:bg-accent/25">
      {/* Sticky Left Habit Info Column */}
      <th
        scope="row"
        className="sticky left-0 z-10 w-[118px] min-w-[118px] max-w-[118px] border-r border-b border-border bg-card px-2 py-1.5 font-normal group-hover:bg-accent/25 md:w-auto md:min-w-[204px] md:max-w-[230px] md:px-3"
      >
        {readOnly ? (
          <div className="flex min-h-9 w-full min-w-0 flex-col justify-center text-left md:min-h-7">
            <span className="flex min-w-0 items-center gap-1">
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                {habit.title}
              </span>
              {habit.isArchived ? (
                <span className="hidden shrink-0 rounded border border-border bg-muted px-1 py-0.5 text-[9px] font-medium text-muted-foreground md:inline">
                  Archived
                </span>
              ) : null}
            </span>
            <span className="mt-0.5 flex items-center gap-1 text-[10px] text-muted-foreground">
              <span className="mono-tabular inline-flex items-center gap-0.5 md:hidden">
                <Flame
                  className={cn(
                    "size-2.5",
                    (summary?.currentStreak ?? 0) > 0
                      ? "text-reminder"
                      : "text-muted-foreground/40"
                  )}
                />
                {summary?.currentStreak ?? 0}
                {summary?.streakUnit === "weeks" ? "w" : "d"}
              </span>
              <span className="md:hidden">·</span>
              <span
                className={cn(
                  "mono-tabular font-semibold md:hidden",
                  summary && summary.completionRate !== null
                    ? summary.completionRate >= 0.75
                      ? "text-done"
                      : summary.completionRate < 0.45
                        ? "text-overdue"
                        : "text-foreground"
                    : "text-muted-foreground"
                )}
              >
                {pctText}
              </span>
              <span className="mono-tabular hidden md:inline">{cadenceTag}</span>
              {habit.category ? (
                <>
                  <span className="hidden md:inline">·</span>
                  <span className="hidden max-w-[80px] truncate md:inline">
                    {habit.category}
                  </span>
                </>
              ) : null}
            </span>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => onInspectHabit?.(habit)}
            className="flex min-h-9 w-full min-w-0 flex-col justify-center rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-7"
          >
            <span className="flex min-w-0 items-center gap-1">
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                {habit.title}
              </span>
              {habit.isArchived ? (
                <span className="hidden shrink-0 rounded border border-border bg-muted px-1 py-0.5 text-[9px] font-medium text-muted-foreground md:inline">
                  Archived
                </span>
              ) : null}
              {hasLinkedTask || habit.autoSyncDailyTask ? (
                <Link2
                  aria-label="Linked with tasks"
                  className="hidden size-3 shrink-0 text-done md:inline"
                />
              ) : null}
            </span>
            <span className="mt-0.5 flex items-center gap-1 text-[10px] text-muted-foreground">
              <span className="mono-tabular inline-flex items-center gap-0.5 md:hidden">
                <Flame
                  className={cn(
                    "size-2.5",
                    (summary?.currentStreak ?? 0) > 0
                      ? "text-reminder"
                      : "text-muted-foreground/40"
                  )}
                />
                {summary?.currentStreak ?? 0}
                {summary?.streakUnit === "weeks" ? "w" : "d"}
              </span>
              <span className="md:hidden">·</span>
              <span
                className={cn(
                  "mono-tabular font-semibold md:hidden",
                  summary && summary.completionRate !== null
                    ? summary.completionRate >= 0.75
                      ? "text-done"
                      : summary.completionRate < 0.45
                        ? "text-overdue"
                        : "text-foreground"
                    : "text-muted-foreground"
                )}
              >
                {pctText}
              </span>
              <span className="mono-tabular hidden md:inline">{cadenceTag}</span>
              {habit.category ? (
                <>
                  <span className="hidden md:inline">·</span>
                  <span className="hidden max-w-[80px] truncate md:inline">
                    {habit.category}
                  </span>
                </>
              ) : null}
            </span>
          </button>
        )}
      </th>

      {/* Scrollable Real Calendar Day Cells — ZERO per-cell Popover instances! */}
      {flatDays.map((day) => {
        const cellKey = `${habit.id}::${day.dateKey}`;
        const log = logsByKey[cellKey] ?? null;
        const isBeforeStart = day.dateKey < habit.startDate;
        const isDisabled = day.isFuture || isBeforeStart;
        const isScheduled = isHabitScheduledOnDate(
          {
            cadenceType: habit.cadenceType,
            scheduledDays,
            startDate: habit.startDate,
          },
          day.dateKey
        );

        return (
          <HabitMatrixCell
            key={day.dateKey}
            habit={habit}
            dateKey={day.dateKey}
            isWeekBoundary={day.isWeekBoundary}
            isToday={day.isToday}
            isDisabled={isDisabled}
            isBeforeStart={isBeforeStart}
            isFuture={day.isFuture}
            isScheduled={isScheduled}
            readOnly={readOnly}
            status={log?.status ?? null}
            note={log?.note ?? null}
            isLate={Boolean(log?.isBackfilledLate)}
            onCycle={onCycle}
            onOpenPopover={onOpenPopover}
          />
        );
      })}

      {/* Sticky Right Streak & Monthly % Summary (desktop md+; folded into left subtitle on mobile) */}
      <td className="sticky right-0 z-10 hidden border-b border-l border-border bg-card px-2.5 py-1.5 text-right align-middle group-hover:bg-accent/25 md:table-cell">
        <div className="flex items-center justify-end gap-2">
          <span
            title={`Current streak (best: ${summary?.bestStreak ?? 0}${
              summary?.streakUnit === "weeks" ? "w" : "d"
            })`}
            className="mono-tabular inline-flex items-center gap-0.5 text-[11px] text-muted-foreground"
          >
            <Flame
              className={cn(
                "size-3",
                (summary?.currentStreak ?? 0) > 0
                  ? "text-reminder"
                  : "text-muted-foreground/40"
              )}
            />
            {summary?.currentStreak ?? 0}
            {summary?.streakUnit === "weeks" ? "w" : "d"}
          </span>
          <span
            className={cn(
              "mono-tabular min-w-[34px] text-right text-xs font-semibold",
              summary && summary.completionRate !== null
                ? summary.completionRate >= 0.75
                  ? "text-done"
                  : summary.completionRate < 0.45
                    ? "text-overdue"
                    : "text-foreground"
                : "text-muted-foreground"
            )}
          >
            {pctText}
          </span>
        </div>
      </td>
    </tr>
  );
});

export function HabitsMatrix({
  calendar,
  todayDateKey,
  habits,
  logsByKey,
  linkedTaskByKey = {},
  summaryByHabitId,
  readOnly = false,
  onCycleLog,
  onSaveCellDetail,
  onInspectHabit,
  onOpenDay,
  missReasonPromptEnabled = false,
  onSetMissReason,
}: HabitsMatrixProps) {
  // Hoisted single shared Popover state (replaces 300-930+ per-cell Radix Popovers!)
  const [activeCell, setActiveCell] = useState<{
    habit: HabitRecord;
    dateKey: string;
  } | null>(null);
  const [missPrompt, setMissPrompt] = useState<MissPromptState | null>(null);
  const [missPromptPaused, setMissPromptPaused] = useState(false);
  const showMissPrompt =
    !readOnly && missReasonPromptEnabled && Boolean(onSetMissReason);
  const anchorRef = useRef<{ getBoundingClientRect: () => DOMRect } | null>(
    null
  );

  useEffect(() => {
    if (!missPrompt) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMissPrompt(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    if (missPromptPaused) {
      return () => window.removeEventListener("keydown", onKeyDown);
    }
    const timer = window.setTimeout(() => setMissPrompt(null), 4_000);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [missPrompt, missPromptPaused]);

  const flatDays = useMemo<FlatCalendarDay[]>(
    () =>
      calendar.weeks.flatMap((week, wIdx) =>
        week.days.map((day, dIdx) => ({
          dateKey: day.dateKey,
          isWeekBoundary: wIdx > 0 && dIdx === 0,
          isToday: day.dateKey === todayDateKey,
          isFuture: day.dateKey > todayDateKey,
        }))
      ),
    [calendar.weeks, todayDateKey]
  );

  const linkedHabitIds = useMemo(() => {
    const set = new Set<string>();
    for (const key of Object.keys(linkedTaskByKey)) {
      const habitId = key.split("::")[0];
      if (habitId) set.add(habitId);
    }
    return set;
  }, [linkedTaskByKey]);

  const handleCycle = useCallback(
    (
      habit: HabitRecord,
      dateKey: string,
      nextStatus: HabitLogStatus | null,
      anchorEl: HTMLButtonElement
    ) => {
      if (showMissPrompt && nextStatus === "missed") {
        const rect = anchorEl.getBoundingClientRect();
        const halfWidth = 168;
        const x = Math.min(
          Math.max(rect.left + rect.width / 2, halfWidth + 8),
          window.innerWidth - halfWidth - 8
        );
        const above = rect.bottom > window.innerHeight - 132;
        setMissPromptPaused(false);
        setMissPrompt({
          habitId: habit.id,
          dateKey,
          x,
          y: above ? rect.top - 6 : rect.bottom + 6,
          above,
        });
      } else {
        setMissPrompt(null);
      }
      onCycleLog?.(habit, dateKey, nextStatus);
    },
    [onCycleLog, showMissPrompt]
  );

  const handleMissReason = useCallback(
    (reason: MissReason) => {
      if (!missPrompt) return;
      onSetMissReason?.({
        habitId: missPrompt.habitId,
        dateKey: missPrompt.dateKey,
        reason,
      });
      setMissPrompt(null);
    },
    [missPrompt, onSetMissReason]
  );

  const handleOpenPopover = useCallback(
    (habit: HabitRecord, dateKey: string, anchorEl: HTMLButtonElement) => {
      anchorRef.current = anchorEl;
      setActiveCell({ habit, dateKey });
    },
    []
  );

  const activeCellKey = activeCell
    ? `${activeCell.habit.id}::${activeCell.dateKey}`
    : null;
  const activeLog = activeCellKey ? (logsByKey[activeCellKey] ?? null) : null;
  const activeLinkedTask = activeCellKey
    ? (linkedTaskByKey[activeCellKey] ?? null)
    : null;

  return (
    <section aria-label="Monthly habit matrix" className="space-y-2">
      {/* Single Shared Hoisted Popover anchored dynamically to clicked cell */}
      <Popover
        open={activeCell !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setActiveCell(null);
        }}
      >
        <PopoverAnchor virtualRef={anchorRef as React.RefObject<HTMLElement>} />
        {activeCell ? (
          <PopoverContent
            align="center"
            side="bottom"
            className="w-72 border-border bg-popover p-3 shadow-none"
          >
            {readOnly ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-xs font-semibold text-foreground">
                    {activeCell.habit.title}
                  </span>
                  <span className="mono-tabular text-[11px] text-muted-foreground">
                    {activeCell.dateKey}
                  </span>
                </div>
                <p className="text-xs leading-relaxed text-foreground">
                  {activeLog?.note}
                </p>
                {activeLog?.isBackfilledLate ? (
                  <p className="inline-flex items-center gap-1 text-[10px] text-muted-foreground">
                    <Clock className="size-2.5" />
                    Backfilled &gt;48h after date
                  </p>
                ) : null}
              </div>
            ) : (
              <CellNotePopoverBody
                key={`${activeCellKey}-${activeLog?.status ?? "none"}-${activeLog?.note ?? ""}`}
                habit={activeCell.habit}
                dateKey={activeCell.dateKey}
                initialStatus={activeLog?.status ?? null}
                initialNote={activeLog?.note ?? ""}
                isBackfilledLate={Boolean(activeLog?.isBackfilledLate)}
                linkedTask={activeLinkedTask}
                onSave={(nextStatus, nextNote) =>
                  onSaveCellDetail?.(
                    activeCell.habit,
                    activeCell.dateKey,
                    nextStatus,
                    nextNote
                  )
                }
                onClose={() => setActiveCell(null)}
              />
            )}
          </PopoverContent>
        ) : null}
      </Popover>

      <div className="folio-scroll overflow-x-auto rounded-md border border-border bg-card">
        <table className="w-full border-separate border-spacing-0 text-left">
          <thead>
            {/* Row 1: Real Calendar Week Groups (W1..W5/W6) */}
            <tr>
              <th
                rowSpan={2}
                scope="col"
                className="sticky left-0 z-20 w-[118px] min-w-[118px] max-w-[118px] border-r border-b border-border bg-card px-2 py-2 align-bottom md:w-auto md:min-w-[204px] md:max-w-[230px] md:px-3"
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                    Habit
                  </span>
                  <span className="mono-tabular text-[10px] text-muted-foreground">
                    {calendar.daysInMonth}d
                  </span>
                </div>
              </th>

              {calendar.weeks.map((week, wIdx) => (
                <th
                  key={week.label}
                  colSpan={week.days.length}
                  scope="colgroup"
                  className={cn(
                    "border-b border-border bg-background/70 px-1.5 py-1 text-center text-[10px] font-medium text-muted-foreground",
                    wIdx > 0 && "border-l border-border"
                  )}
                >
                  <span className="mono-tabular font-semibold text-foreground">
                    {week.label}
                  </span>
                  {week.days.length >= 2 ? (
                    <span className="ml-1 hidden font-normal text-muted-foreground sm:inline">
                      {week.dateRangeLabel}
                    </span>
                  ) : null}
                </th>
              ))}

              <th
                rowSpan={2}
                scope="col"
                className="sticky right-0 z-20 hidden min-w-[92px] border-b border-l border-border bg-card px-2.5 py-2 text-right align-bottom md:table-cell"
              >
                <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
                  Streak / %
                </span>
              </th>
            </tr>

            {/* Row 2: Real Calendar Day Columns (1..28/29/30/31) */}
            <tr>
              {calendar.weeks.flatMap((week, wIdx) =>
                week.days.map((day, dIdx) => {
                  const isToday = day.dateKey === todayDateKey;
                  const isFuture = day.dateKey > todayDateKey;
                  return (
                    <th
                      key={day.dateKey}
                      scope="col"
                      className={cn(
                        "border-b border-border px-0.5 py-1.5 text-center align-middle",
                        wIdx > 0 && dIdx === 0 && "border-l border-border",
                        isToday ? "bg-reminder/12" : "bg-card"
                      )}
                    >
                      <div className="flex flex-col items-center leading-none">
                        <span
                          className={cn(
                            "text-[9px] uppercase",
                            isToday
                              ? "font-semibold text-reminder"
                              : "text-muted-foreground"
                          )}
                        >
                          {day.weekdayLetter}
                        </span>
                        {onOpenDay ? (
                          <button
                            type="button"
                            disabled={isFuture}
                            onClick={() => onOpenDay(day.dateKey)}
                            aria-label={`Open day ${day.dateKey}`}
                            className={cn(
                              "mono-tabular mt-1 flex h-5 min-w-5 items-center justify-center rounded px-0.5 text-[10px] hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed",
                              isToday
                                ? "bg-primary font-semibold text-primary-foreground"
                                : isFuture
                                  ? "text-muted-foreground/60"
                                  : "font-medium text-foreground"
                            )}
                          >
                            {day.dayOfMonth}
                          </button>
                        ) : (
                          <span
                            className={cn(
                              "mono-tabular mt-1 flex h-4 min-w-4 items-center justify-center rounded px-0.5 text-[10px]",
                              isToday
                                ? "bg-primary font-semibold text-primary-foreground"
                                : isFuture
                                  ? "text-muted-foreground/60"
                                  : "font-medium text-foreground"
                            )}
                          >
                            {day.dayOfMonth}
                          </span>
                        )}
                      </div>
                    </th>
                  );
                })
              )}
            </tr>
          </thead>

          <tbody>
            {habits.map((habit) => (
              <HabitMatrixRow
                key={habit.id}
                habit={habit}
                flatDays={flatDays}
                logsByKey={logsByKey}
                summary={summaryByHabitId[habit.id]}
                hasLinkedTask={linkedHabitIds.has(habit.id)}
                readOnly={readOnly}
                onCycle={handleCycle}
                onOpenPopover={handleOpenPopover}
                onInspectHabit={onInspectHabit}
              />
            ))}
          </tbody>
        </table>
      </div>

      {/* Compact Matrix Legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-muted-foreground">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <span className="inline-flex size-4 items-center justify-center rounded border border-done/55 bg-done/15 text-done">
              <Check className="size-2.5 stroke-[2.5]" />
            </span>
            Done
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-flex size-4 items-center justify-center rounded border border-overdue/45 bg-overdue/12 text-overdue">
              <X className="size-2.5 stroke-[2.3]" />
            </span>
            Missed
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-flex size-4 items-center justify-center rounded border border-border bg-muted text-muted-foreground">
              <Minus className="size-2.5 stroke-[2.3]" />
            </span>
            Skipped (rest)
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="size-1.5 rounded-full bg-foreground" />
            Micro-note
          </span>
          <span className="inline-flex items-center gap-1">
            <Clock className="size-3 text-muted-foreground" />
            &gt;48h backfill
          </span>
        </div>

        <span className="inline-flex items-center gap-1">
          <Repeat2 className="size-3" />
          {readOnly
            ? "Read-only ledger · Tap or hover noted cells for context"
            : "Click to cycle · Right-click or Shift+click for note"}
        </span>
      </div>

      {showMissPrompt && missPrompt
        ? createPortal(
            <div
              role="region"
              aria-label="Why was this habit missed?"
              onMouseEnter={() => setMissPromptPaused(true)}
              onMouseLeave={() => setMissPromptPaused(false)}
              onFocus={() => setMissPromptPaused(true)}
              onBlur={() => setMissPromptPaused(false)}
              className="fixed z-[80] w-[336px] max-w-[calc(100vw-16px)] rounded-md border border-border bg-popover p-2 shadow-lg"
              style={{
                left: missPrompt.x,
                top: missPrompt.y,
                transform: missPrompt.above
                  ? "translate(-50%, -100%)"
                  : "translateX(-50%)",
              }}
            >
              <div className="mb-1.5 flex items-center justify-between gap-2 px-0.5">
                <span className="text-[11px] font-medium text-muted-foreground">
                  Why? (optional)
                </span>
                <button
                  type="button"
                  onClick={() => setMissPrompt(null)}
                  aria-label="Skip miss reason"
                  className="min-h-8 rounded px-2 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground md:min-h-6 md:px-1.5"
                >
                  Skip
                </button>
              </div>
              <div className="flex flex-wrap gap-1">
                {MISS_REASON_CHIPS.map((chip) => (
                  <button
                    key={chip.reason}
                    type="button"
                    onClick={() => handleMissReason(chip.reason)}
                    data-miss-reason={chip.reason}
                    className="min-h-9 rounded border border-border bg-background px-2.5 text-[11px] text-foreground transition-colors hover:border-primary hover:bg-primary/10 md:min-h-7 md:px-2"
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            </div>,
            document.body
          )
        : null}
    </section>
  );
}
