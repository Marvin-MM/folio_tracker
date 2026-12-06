"use client";

import { createParts, type PartProps } from "@ui-sdk/react/primitive";
import { Check, Clock, Minus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  HABIT_PICKER_ITEMS,
  habitStatusPicker,
  type HabitPickerStatus,
  type HabitStatusPickerOptions,
} from "./habit-status-picker.primitive";

const parts = createParts(habitStatusPicker, {
  root: "div",
  option: "button",
});

export const HabitStatusPickerRoot = parts.Root;
export const HabitStatusPickerOption = parts.Option;

const STATUS_STYLES: Record<HabitPickerStatus, string> = {
  done: "data-checked:border-done/50 data-checked:bg-done/15 data-checked:text-done",
  missed:
    "data-checked:border-overdue/50 data-checked:bg-overdue/12 data-checked:text-overdue",
  skipped:
    "data-checked:border-border data-checked:bg-muted data-checked:text-foreground",
  remind_later:
    "data-checked:border-reminder/50 data-checked:bg-reminder/12 data-checked:text-reminder",
};

function StatusIcon({ status }: { status: HabitPickerStatus }) {
  switch (status) {
    case "done":
      return <Check className="size-3.5 shrink-0" aria-hidden="true" />;
    case "missed":
      return <X className="size-3.5 shrink-0" aria-hidden="true" />;
    case "skipped":
      return <Minus className="size-3.5 shrink-0" aria-hidden="true" />;
    case "remind_later":
      return <Clock className="size-3.5 shrink-0" aria-hidden="true" />;
  }
}

export type HabitStatusPickerProps = HabitStatusPickerOptions &
  Omit<PartProps<"div">, "defaultValue" | "onChange"> & {
    className?: string;
    includeRemindLater?: boolean;
  };

export function HabitStatusPicker({
  className,
  includeRemindLater = false,
  ...props
}: HabitStatusPickerProps) {
  const items = includeRemindLater
    ? HABIT_PICKER_ITEMS
    : HABIT_PICKER_ITEMS.filter((item) => item.value !== "remind_later");
  return (
    <parts.Root
      {...props}
      className={cn(
        "inline-flex flex-wrap items-center gap-1 rounded-md border border-border bg-card p-1",
        className
      )}
    >
      {items.map((item) => (
        <parts.Option
          key={item.value}
          value={item.value}
          className={cn(
            "mira-row inline-flex items-center gap-1.5 rounded border border-transparent px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring data-disabled:pointer-events-none data-disabled:opacity-50",
            STATUS_STYLES[item.value]
          )}
        >
          <StatusIcon status={item.value} />
          <span>{item.label}</span>
        </parts.Option>
      ))}
    </parts.Root>
  );
}
