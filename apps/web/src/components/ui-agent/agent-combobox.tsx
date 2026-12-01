"use client";

import type { ChangeDetails } from "@ui-sdk/core";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxLabel,
  ComboboxList,
  ComboboxTrigger,
  type ComboboxProps,
  type ComboboxValueChangeReason,
} from "@ui-sdk/react/combobox";
import { Check, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

export interface AgentComboboxOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly keywords?: string[];
}

export type AgentComboboxProps = Omit<
  ComboboxProps<string, false>,
  "children" | "multiple" | "value" | "defaultValue" | "onValueChange"
> & {
  label: string;
  options: readonly AgentComboboxOption[];
  placeholder?: string;
  emptyText?: string;
  value?: string | null;
  defaultValue?: string | null;
  onValueChange?: (
    value: string | null,
    details: ChangeDetails<ComboboxValueChangeReason>
  ) => void;
  className?: string;
};

export function AgentCombobox({
  label,
  options,
  placeholder = "Search…",
  emptyText = "No matches found.",
  className,
  ...props
}: AgentComboboxProps) {
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <Combobox
        {...props}
        items={options.map((o) => ({
          value: o.value,
          label: o.label,
          disabled: o.disabled,
        }))}
        itemToLabel={(val) =>
          options.find((opt) => opt.value === val)?.label ?? val
        }
      >
        <ComboboxLabel className="text-xs font-medium text-foreground">
          {label}
        </ComboboxLabel>
        <div className="relative flex items-center">
          <ComboboxInput
            placeholder={placeholder}
            className="mira-row w-full rounded-md border border-input bg-card pr-8 pl-2.5 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring data-disabled:opacity-50"
          />
          <ComboboxTrigger
            aria-label={`Show ${label} options`}
            className="absolute right-1 inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ChevronDown className="size-3.5" aria-hidden="true" />
          </ComboboxTrigger>
        </div>
        <ComboboxContent
          sideOffset={4}
          className="z-50 max-h-(--available-height) min-w-(--anchor-width) overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
        >
          <ComboboxEmpty className="px-2 py-2 text-xs text-muted-foreground">
            {emptyText}
          </ComboboxEmpty>
          <ComboboxList>
            {options.map((option) => (
              <ComboboxItem
                key={option.value}
                value={option.value}
                label={option.label}
                disabled={option.disabled}
                keywords={option.keywords}
                className="mira-row flex cursor-default items-center justify-between gap-2 rounded px-2 text-xs text-foreground outline-none data-highlighted:bg-accent data-selected:font-medium data-disabled:opacity-45"
              >
                <span className="truncate">{option.label}</span>
                <ComboboxItemIndicator className="text-done">
                  <Check className="size-3.5" aria-hidden="true" />
                </ComboboxItemIndicator>
              </ComboboxItem>
            ))}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </div>
  );
}
