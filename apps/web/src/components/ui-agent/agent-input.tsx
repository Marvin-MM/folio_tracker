"use client";

import type { ComponentProps } from "react";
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
  description?: string;
  error?: string | null;
  clearable?: boolean;
  secret?: boolean;
  wrapperClassName?: string;
}

export function AgentInput({
  label,
  description,
  error,
  clearable = false,
  secret = false,
  className,
  wrapperClassName,
  ...props
}: AgentInputProps) {
  const inputClasses = cn(
    "mira-row w-full rounded-md border border-input bg-card px-2.5 text-xs text-foreground placeholder:text-muted-foreground transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring data-disabled:cursor-not-allowed data-disabled:opacity-50",
    clearable && "pr-7",
    className
  );

  const inputElement = clearable ? (
    <InputGroup className="relative flex items-center">
      <Input
        {...props}
        data-agent-secret={secret ? "" : undefined}
        className={inputClasses}
      />
      <InputClear
        aria-label={label ? `Clear ${label}` : "Clear input"}
        className="absolute right-1.5 inline-flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
      >
        <X className="size-3" aria-hidden="true" />
      </InputClear>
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
      className={cn("flex flex-col gap-1", wrapperClassName)}
    >
      {label ? (
        <FieldLabel className="text-xs font-medium text-foreground">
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
