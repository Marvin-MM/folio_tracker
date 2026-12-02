"use client";

import type { ComponentProps } from "react";
import { Button as UiSdkButton } from "@ui-sdk/react/button";
import { cn } from "@/lib/utils";

export type AgentButtonVariant =
  | "primary"
  | "outline"
  | "ghost"
  | "destructive";

export interface AgentButtonProps extends ComponentProps<typeof UiSdkButton> {
  variant?: AgentButtonVariant;
  confirmPrompt?: string;
}

const VARIANT_CLASSES: Record<AgentButtonVariant, string> = {
  primary:
    "border border-primary bg-primary text-primary-foreground hover:bg-primary/90",
  outline:
    "border border-border bg-card text-foreground hover:bg-muted/60",
  ghost:
    "border border-transparent bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground",
  destructive:
    "border border-overdue/40 bg-overdue/10 text-overdue hover:bg-overdue/15",
};

export function AgentButton({
  variant = "primary",
  confirmPrompt,
  className,
  ...props
}: AgentButtonProps) {
  return (
    <UiSdkButton
      {...props}
      data-agent-confirm={confirmPrompt}
      className={cn(
        "mira-row inline-flex items-center justify-center gap-1.5 rounded-md px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring data-disabled:pointer-events-none data-disabled:opacity-50",
        VARIANT_CLASSES[variant],
        className
      )}
    />
  );
}
