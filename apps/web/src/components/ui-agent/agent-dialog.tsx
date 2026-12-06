"use client";

import type { ComponentProps, ReactNode } from "react";
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@ui-sdk/react/dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

export interface AgentDialogProps
  extends Omit<ComponentProps<typeof Dialog>, "children"> {
  triggerLabel?: string;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  triggerClassName?: string;
  contentClassName?: string;
}

export function AgentDialog({
  triggerLabel,
  title,
  description,
  children,
  footer,
  triggerClassName,
  contentClassName,
  ...props
}: AgentDialogProps) {
  return (
    <Dialog {...props}>
      {triggerLabel ? (
        <DialogTrigger
          className={cn(
            "mira-row inline-flex items-center justify-center rounded-md border border-border bg-card px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
            triggerClassName
          )}
        >
          {triggerLabel}
        </DialogTrigger>
      ) : null}
      <DialogBackdrop className="fixed inset-0 z-50 bg-black/45 dark:bg-black/75 transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0" />
      <DialogContent
        keepMounted
        className={cn(
          "fixed top-1/2 left-1/2 z-50 w-[min(calc(100vw-2rem),28rem)] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-card p-4 text-card-foreground shadow-lg transition-[opacity,transform] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0",
          contentClassName
        )}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="space-y-1">
            <DialogTitle className="text-sm font-semibold text-foreground">
              {title}
            </DialogTitle>
            {description ? (
              <DialogDescription className="text-xs text-muted-foreground">
                {description}
              </DialogDescription>
            ) : null}
          </div>
          <DialogClose
            aria-label={`Close ${title}`}
            className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <X className="size-3.5" aria-hidden="true" />
          </DialogClose>
        </div>
        <div className="mt-3">{children}</div>
        {footer ? (
          <div className="mt-4 flex items-center justify-end gap-2">
            {footer}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
