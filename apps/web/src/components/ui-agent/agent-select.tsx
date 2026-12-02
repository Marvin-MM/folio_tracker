"use client";

import type { ChangeDetails } from "@ui-sdk/core";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectItemIndicator,
  SelectLabel,
  SelectTrigger,
  SelectValue,
  type SelectProps,
  type SelectValueChangeReason,
} from "@ui-sdk/react/select";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

export interface AgentSelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
}

export type AgentSelectProps = Omit<
  SelectProps<string, false>,
  "items" | "children" | "multiple" | "value" | "defaultValue" | "onValueChange"
> & {
  label?: string;
  hideLabel?: boolean;
  options: readonly AgentSelectOption[];
  placeholder?: string;
  value?: string | null;
  defaultValue?: string | null;
  onValueChange?: (
    value: string | null,
    details: ChangeDetails<SelectValueChangeReason>
  ) => void;
  triggerClassName?: string;
  contentClassName?: string;
  className?: string;
};

export function AgentSelect({
  label,
  hideLabel = false,
  options,
  placeholder = "Select an option",
  triggerClassName,
  contentClassName,
  className,
  ...props
}: AgentSelectProps) {
  return (
    <div className={cn("relative flex flex-col gap-1", className)}>
      <Select
        {...props}
        items={options.map((o) => ({
          value: o.value,
          label: o.label,
          disabled: o.disabled,
        }))}
        placeholder={placeholder}
      >
        {label ? (
          <SelectLabel
            className={
              hideLabel
                ? "sr-only"
                : "text-xs font-medium text-foreground"
            }
          >
            {label}
          </SelectLabel>
        ) : null}
        <SelectTrigger
          className={cn(
            "mira-row inline-flex w-full items-center justify-between gap-2 rounded-md border border-input bg-card px-2.5 text-xs text-foreground transition-colors hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring data-disabled:cursor-not-allowed data-disabled:opacity-50",
            triggerClassName
          )}
        >
          <SelectValue className="truncate" />
          <ChevronDown
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
        </SelectTrigger>
        <SelectContent
          sideOffset={4}
          className={cn(
            "z-50 max-h-(--available-height) min-w-(--anchor-width) overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md",
            contentClassName
          )}
        >
          {options.map((option) => (
            <SelectItem
              key={option.value}
              value={option.value}
              label={option.label}
              disabled={option.disabled}
              className="mira-row flex cursor-default items-center justify-between gap-2 rounded px-2 text-xs text-foreground outline-none data-highlighted:bg-accent data-selected:font-medium data-disabled:opacity-45"
            >
              <span className="truncate">{option.label}</span>
              <SelectItemIndicator className="text-done">
                <Check className="size-3.5" aria-hidden="true" />
              </SelectItemIndicator>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
