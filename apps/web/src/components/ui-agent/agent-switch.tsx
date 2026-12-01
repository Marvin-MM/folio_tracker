"use client";

import type { ComponentProps } from "react";
import { Field, FieldDescription, FieldLabel } from "@ui-sdk/react/field";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import { cn } from "@/lib/utils";

export interface AgentSwitchProps
  extends Omit<ComponentProps<typeof Switch>, "children"> {
  label: string;
  description?: string;
  className?: string;
}

export function AgentSwitch({
  label,
  description,
  className,
  ...props
}: AgentSwitchProps) {
  return (
    <Field
      className={cn(
        "flex items-center justify-between gap-3 rounded-md border border-border bg-card px-3 py-2",
        className
      )}
    >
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
      <Switch
        {...props}
        className="relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-input bg-muted p-0.5 transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring data-checked:border-done data-checked:bg-done data-disabled:cursor-not-allowed data-disabled:opacity-50"
      >
        <SwitchThumb className="block size-3.5 rounded-full bg-card shadow-xs transition-transform data-checked:translate-x-4" />
      </Switch>
    </Field>
  );
}
