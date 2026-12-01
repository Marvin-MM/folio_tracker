"use client";

import type { ComponentProps } from "react";
import { Checkbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Check, Minus } from "lucide-react";
import { cn } from "@/lib/utils";

export interface AgentCheckboxProps
  extends Omit<ComponentProps<typeof Checkbox>, "children"> {
  label: string;
  description?: string;
  className?: string;
}

export function AgentCheckbox({
  label,
  description,
  className,
  ...props
}: AgentCheckboxProps) {
  return (
    <Field className={cn("flex items-start gap-2.5", className)}>
      <Checkbox
        {...props}
        className="mt-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded border border-input bg-card text-primary-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring data-checked:border-primary data-checked:bg-primary data-indeterminate:border-primary data-indeterminate:bg-primary data-disabled:cursor-not-allowed data-disabled:opacity-50"
      >
        <CheckboxIndicator>
          {(state) =>
            state.indeterminate ? (
              <Minus className="size-3" aria-hidden="true" />
            ) : (
              <Check className="size-3" aria-hidden="true" />
            )
          }
        </CheckboxIndicator>
      </Checkbox>
      <div className="flex flex-col gap-0.5">
        <FieldLabel className="text-xs font-medium text-foreground">
          {label}
        </FieldLabel>
        {description ? (
          <FieldDescription className="text-[11px] text-muted-foreground">
            {description}
          </FieldDescription>
        ) : null}
      </div>
    </Field>
  );
}
