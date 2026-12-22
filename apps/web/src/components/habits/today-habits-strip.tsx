"use client";

import { useMemo, useOptimistic, useState, useTransition } from "react";
import Link from "next/link";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Flame,
  Minus,
  Repeat2,
  X,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import {
  logHabitDayAction,
  setHabitMissReasonAction,
} from "@/actions/habits";
import { isFeatureEnabled } from "@/config/features";
import { useInvalidateWorkspace } from "@/hooks/use-workspace-queries";
import { cn } from "@/lib/utils";
import type { HabitLogStatus, HabitMissReason } from "@repo/db/schema";
import {
  BUILT_IN_VIEWS,
  filterHabitsForView,
  type HabitSavedView,
} from "@repo/core/domain/habit-views";
import type { TodayHabitStripItem } from "@repo/core/services/habit-service";

const MISS_REASON_LABELS: Record<HabitMissReason, string> = {
  tired: "Tired",
  work: "Work",
  travel: "Travel",
  forgot: "Forgot",
  sick: "Sick",
  low_motivation: "Low drive",
  other: "Other",
};

interface TodayHabitsStripProps {
  todayDateKey: string;
  initialItems: TodayHabitStripItem[];
}

type StripOptimisticAction =
  | { type: "status"; habitId: string; status: HabitLogStatus | null }
  | { type: "miss_reason"; habitId: string; reason: HabitMissReason | null };

export function TodayHabitsStrip({
  todayDateKey,
  initialItems,
}: TodayHabitsStripProps) {
  const [expanded, setExpanded] = useState(true);
  const [lowEnergyOnly, setLowEnergyOnly] = useState(false);
  const invalidate = useInvalidateWorkspace();
  const [, startTransition] = useTransition();
  const missReasonEnabled = isFeatureEnabled("missReasonPrompt");

  const lowEnergyView = useMemo<HabitSavedView | null>(() => {
    if (!isFeatureEnabled("savedViews")) return null;
    const seed = BUILT_IN_VIEWS.find((view) => view.slug === "low-energy-day");
    if (!seed) return null;
    return {
      id: `builtin:low-energy-day`,
      name: seed.name,
      kind: seed.kind,
      builtIn: true,
      hidden: false,
      order: 0,
      filter: seed.filter,
      groupBy: seed.groupBy,
      sortBy: seed.sortBy,
      updatedAt: 0,
    };
  }, []);

  const [optimisticItems, applyOptimistic] = useOptimistic<
    TodayHabitStripItem[],
    StripOptimisticAction
  >(initialItems, (state, action) =>
    state.map((item) => {
      if (item.habit.id !== action.habitId) return item;
      if (action.type === "miss_reason") {
        if (!item.log || item.log.status !== "missed") return item;
        return {
          ...item,
          log: { ...item.log, missReason: action.reason },
        };
      }
      if (action.status === null) {
        return { ...item, log: null };
      }
      const nextReason =
        action.status === "missed" ? (item.log?.missReason ?? null) : null;
      return {
        ...item,
        log: item.log
          ? { ...item.log, status: action.status, missReason: nextReason }
          : {
              id: `optimistic-${action.habitId}`,
              habitId: action.habitId,
              userId: item.habit.userId,
              dateKey: todayDateKey,
              status: action.status,
              note: null,
              missReason: nextReason,
              source: "button",
              loggedAt: 0,
              isBackfilledLate: false,
            },
      };
    })
  );

  const baseVisibleItems = optimisticItems.filter(
    (item) => item.scheduledToday || item.log !== null
  );
  const lowEnergyIds =
    lowEnergyView && lowEnergyOnly
      ? new Set(
          filterHabitsForView(
            baseVisibleItems.map((item) => item.habit),
            lowEnergyView
          ).map((habit) => habit.id)
        )
      : null;
  const visibleItems = lowEnergyIds
    ? baseVisibleItems.filter((item) => lowEnergyIds.has(item.habit.id))
    : baseVisibleItems;

  if (baseVisibleItems.length === 0) {
    return null;
  }

  const doneCount = visibleItems.filter((i) => i.log?.status === "done").length;
  const skippedCount = visibleItems.filter(
    (i) => i.log?.status === "skipped"
  ).length;
  const missedCount = visibleItems.filter(
    (i) => i.log?.status === "missed"
  ).length;
  const targetCount = Math.max(0, visibleItems.length - skippedCount);

  const handleToggleStatus = (
    item: TodayHabitStripItem,
    nextStatus: HabitLogStatus
  ) => {
    const resolved: HabitLogStatus | null =
      item.log?.status === nextStatus ? null : nextStatus;

    startTransition(async () => {
      applyOptimistic({
        type: "status",
        habitId: item.habit.id,
        status: resolved,
      });
      const result = await logHabitDayAction({
        habitId: item.habit.id,
        dateKey: todayDateKey,
        status: resolved,
        ...(missReasonEnabled ? { source: "button" as const } : {}),
      });

      if (!result.ok) {
        toast.error(result.error.message);
        return;
      }
      await invalidate(["habits", "today", "tasks", "sidebar"]);
    });
  };

  const handleMissReasonChange = (
    item: TodayHabitStripItem,
    reason: HabitMissReason | null
  ) => {
    startTransition(async () => {
      applyOptimistic({
        type: "miss_reason",
        habitId: item.habit.id,
        reason,
      });
      const result = await setHabitMissReasonAction({
        habitId: item.habit.id,
        dateKey: todayDateKey,
        reason,
      });
      if (!result.ok) {
        toast.error(result.error.message);
        return;
      }
      await invalidate(["habits", "today", "sidebar"]);
    });
  };

  return (
    <section
      aria-label="Today's habits check-in"
      className="mb-4 rounded-md border border-border bg-card"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          aria-expanded={expanded}
          className="inline-flex min-h-9 items-center gap-1.5 text-left text-xs font-medium text-foreground md:min-h-7"
        >
          {expanded ? (
            <ChevronDown className="size-3.5 text-muted-foreground" />
          ) : (
            <ChevronRight className="size-3.5 text-muted-foreground" />
          )}
          <Repeat2 className="size-3.5 text-done" />
          <span>Today&apos;s Habits</span>
          <span className="mono-tabular rounded border border-border bg-background px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
            {doneCount}/{targetCount}
          </span>
          {missedCount > 0 ? (
            <span className="mono-tabular rounded border border-overdue/40 bg-overdue/10 px-1.5 py-0.5 text-[10px] font-medium text-overdue">
              {missedCount} missed
            </span>
          ) : null}
        </button>

        <div className="flex items-center gap-1">
          {lowEnergyView ? (
            <button
              type="button"
              onClick={() => setLowEnergyOnly((value) => !value)}
              aria-pressed={lowEnergyOnly}
              title="Show only low-energy habits"
              className={cn(
                "inline-flex min-h-9 items-center gap-1 rounded border px-2 text-[11px] font-medium transition-colors md:min-h-7",
                lowEnergyOnly
                  ? "border-primary bg-primary/10 text-primary"
                  : "border-border bg-background text-muted-foreground hover:text-foreground"
              )}
            >
              <Zap className="size-3" />
              Low-energy day
            </button>
          ) : null}
          {isFeatureEnabled("dayPage") ? (
            <Link
              href={`/app/day/${todayDateKey}`}
              className="inline-flex min-h-9 items-center px-1 text-[11px] font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline md:min-h-6"
            >
              Day →
            </Link>
          ) : null}
          <Link
            href="/app/habits"
            className="inline-flex min-h-9 items-center px-1 text-[11px] font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline md:min-h-6"
          >
            Matrix →
          </Link>
        </div>
      </div>

      {expanded ? (
        visibleItems.length === 0 ? (
          <p className="border-t border-border px-3 py-2.5 text-[11px] text-muted-foreground">
            No low-energy habits scheduled today. Tap “Low-energy day” again to
            show everything.
          </p>
        ) : (
          // Columns follow the space this strip has, not the window: Panda or the sidebar may be open beside it.
          <div className="@container border-t border-border">
            <div className="grid grid-cols-1 gap-2 p-3 @lg:grid-cols-2 @3xl:grid-cols-3">
              {visibleItems.map((item) => {
                const status = item.log?.status ?? null;
                const isDone = status === "done";
                const isMissed = status === "missed";
                const isSkipped = status === "skipped";

                return (
                  <div
                    key={item.habit.id}
                    data-habit-status={status ?? "pending"}
                    className={cn(
                      "flex min-w-0 flex-col justify-between gap-2 rounded-md border px-2.5 py-2 text-xs transition-colors",
                      isDone
                        ? "border-done/45 bg-done/10 text-foreground"
                        : isMissed
                          ? "border-overdue/45 bg-overdue/10 text-foreground"
                          : isSkipped
                            ? "border-border bg-muted/60 text-muted-foreground"
                            : "border-border bg-background text-foreground"
                    )}
                  >
                    <div className="flex min-w-0 items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => handleToggleStatus(item, "done")}
                        aria-label={
                          isDone
                            ? `Unmark ${item.habit.title} done`
                            : `Mark ${item.habit.title} done`
                        }
                        aria-pressed={isDone}
                        className="flex min-h-8 min-w-0 flex-1 items-center gap-2 text-left md:min-h-6"
                      >
                        <span
                          className={cn(
                            "flex size-4 shrink-0 items-center justify-center rounded-sm border transition-colors",
                            isDone
                              ? "border-done bg-done text-primary-foreground"
                              : isMissed
                                ? "border-overdue/60 bg-overdue/15 text-overdue"
                                : "border-border bg-card text-transparent"
                          )}
                        >
                          {isMissed ? (
                            <X className="size-2.5 stroke-[2.5]" />
                          ) : (
                            <Check className="size-2.5 stroke-[2.5]" />
                          )}
                        </span>
                        <span
                          className={cn(
                            "min-w-0 flex-1 truncate font-medium",
                            isDone && "line-through opacity-80",
                            isMissed && "text-overdue",
                            isSkipped && "line-through opacity-65"
                          )}
                        >
                          {item.habit.title}
                        </span>
                      </button>

                      <div className="flex shrink-0 items-center gap-1">
                        {item.currentStreak > 0 ? (
                          <span className="mono-tabular inline-flex items-center gap-0.5 pr-0.5 text-[10px] text-muted-foreground">
                            <Flame className="size-2.5 text-reminder" />
                            {item.currentStreak}
                            {item.streakUnit === "weeks" ? "w" : "d"}
                          </span>
                        ) : null}

                        <button
                          type="button"
                          onClick={() => handleToggleStatus(item, "missed")}
                          aria-label={
                            isMissed
                              ? `Clear missed for ${item.habit.title}`
                              : `Mark ${item.habit.title} missed`
                          }
                          title={
                            isMissed ? "Missed (click to clear)" : "Mark missed today"
                          }
                          aria-pressed={isMissed}
                          className={cn(
                            "flex size-8 items-center justify-center rounded border transition-colors md:size-6",
                            isMissed
                              ? "border-overdue/60 bg-overdue/15 text-overdue"
                              : "border-transparent text-muted-foreground hover:border-overdue/40 hover:bg-overdue/10 hover:text-overdue"
                          )}
                        >
                          <X className="size-3" />
                        </button>

                        <button
                          type="button"
                          onClick={() => handleToggleStatus(item, "skipped")}
                          aria-label={
                            isSkipped
                              ? `Clear skip for ${item.habit.title}`
                              : `Skip ${item.habit.title} today`
                          }
                          title={
                            isSkipped ? "Skipped (click to clear)" : "Skip today"
                          }
                          aria-pressed={isSkipped}
                          className={cn(
                            "flex size-8 items-center justify-center rounded border transition-colors md:size-6",
                            isSkipped
                              ? "border-foreground/40 bg-accent text-foreground"
                              : "border-transparent text-muted-foreground hover:border-border hover:bg-accent hover:text-foreground"
                          )}
                        >
                          <Minus className="size-3" />
                        </button>
                      </div>
                    </div>

                    {missReasonEnabled && isMissed ? (
                      <div className="flex items-center gap-2 border-t border-overdue/20 pt-1.5">
                        <span className="shrink-0 text-[10px] font-medium text-muted-foreground">
                          Reason
                        </span>
                        <select
                          name={`today-miss-reason-${item.habit.id}`}
                          aria-label={`Reason for missing ${item.habit.title}`}
                          value={item.log?.missReason ?? ""}
                          onChange={(event) =>
                            handleMissReasonChange(
                              item,
                              (event.target.value || null) as HabitMissReason | null
                            )
                          }
                          className="h-8 min-w-0 flex-1 rounded border border-overdue/35 bg-background px-2 text-[11px] text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring md:h-6 md:text-[10px]"
                        >
                          <option value="">Why missed?</option>
                          {Object.entries(MISS_REASON_LABELS).map(
                            ([value, label]) => (
                              <option key={value} value={value}>
                                {label}
                              </option>
                            )
                          )}
                        </select>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          </div>
        )
      ) : null}
    </section>
  );
}
