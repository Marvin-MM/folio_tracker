"use client";

import type { ComponentProps, ReactNode } from "react";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@ui-sdk/react/field";
import { Input, InputClear, InputGroup } from "@ui-sdk/react/input";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface AgentInputProps extends ComponentProps<typeof Input> {
  label?: string;
  hideLabel?: boolean;
  description?: string;
  error?: string | null;
  clearable?: boolean;
  secret?: boolean;
  leadingIcon?: ReactNode;
  wrapperClassName?: string;
}

export function AgentInput({
  label,
  hideLabel = false,
  description,
  error,
  clearable = false,
  secret = false,
  leadingIcon,
  className,
  wrapperClassName,
  ...props
}: AgentInputProps) {
  const inputClasses = cn(
    "mira-row w-full rounded-md border border-input bg-card px-2.5 text-xs text-foreground placeholder:text-muted-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring data-disabled:cursor-not-allowed data-disabled:opacity-50",
    clearable && "pr-7",
    leadingIcon && "pl-8",
    className
  );

  const inputElement =
    clearable || leadingIcon ? (
      <InputGroup className="relative flex w-full items-center">
        {leadingIcon ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute left-2.5 inline-flex items-center text-muted-foreground"
          >
            {leadingIcon}
          </span>
        ) : null}
        <Input
          {...props}
          data-agent-secret={secret ? "" : undefined}
          className={inputClasses}
        />
        {clearable ? (
          <InputClear
            aria-label={label ? `Clear ${label}` : "Clear input"}
            className="absolute right-1.5 inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <X className="size-3" aria-hidden="true" />
          </InputClear>
        ) : null}
      </InputGroup>
    ) : (
      <Input
        {...props}
        data-agent-secret={secret ? "" : undefined}
        className={inputClasses}
      />
    );

  if (!label && !description && !error) {
    return inputElement;
  }

  return (
    <Field
      invalid={error ? true : undefined}
      data-agent-secret={secret ? "" : undefined}
      className={cn("relative flex flex-col gap-1", wrapperClassName)}
    >
      {label ? (
        <FieldLabel
          className={
            hideLabel ? "sr-only" : "text-xs font-medium text-foreground"
          }
        >
          {label}
        </FieldLabel>
      ) : null}
      {inputElement}
      {description ? (
        <FieldDescription className="text-[11px] text-muted-foreground">
          {description}
        </FieldDescription>
      ) : null}
      {error ? (
        <FieldError match className="text-[11px] text-overdue">
          {error}
        </FieldError>
      ) : null}
    </Field>
  );
}
