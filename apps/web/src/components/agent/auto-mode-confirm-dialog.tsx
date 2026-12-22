"use client";

import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { Check, ShieldCheck, Zap } from "lucide-react";

export interface AutoModeConfirmDialogProps {
  readonly open: boolean;
  readonly pending?: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void | Promise<unknown>;
}

export function AutoModeConfirmDialog({
  open,
  pending = false,
  onOpenChange,
  onConfirm,
}: AutoModeConfirmDialogProps) {
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next, details) => {
        if (!next && details.returnValue === "confirm") {
          void onConfirm();
        }
        onOpenChange(next);
      }}
    >
      <AlertDialogBackdrop className="fixed inset-0 z-[70] bg-black/45 dark:bg-black/75 transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0" />
      <AlertDialogContent
        data-agent-hidden=""
        className="fixed top-1/2 left-1/2 z-[70] w-[min(calc(100vw-2rem),28rem)] -translate-x-1/2 -translate-y-1/2 space-y-4 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl transition-[opacity,scale] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0"
      >
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-done/35 bg-done/12 text-done">
            <Zap className="size-4" aria-hidden="true" />
          </div>
          <div className="min-w-0 space-y-1">
            <AlertDialogTitle className="text-sm font-semibold tracking-tight text-foreground">
              Enable Auto Mode (Full Access)?
            </AlertDialogTitle>
            <AlertDialogDescription className="text-xs leading-relaxed text-muted-foreground">
              Panda will carry out your workspace requests directly without pausing for approval cards first.
            </AlertDialogDescription>
          </div>
        </div>

        <div className="space-y-2.5 rounded-lg border border-border bg-background p-3 text-xs">
          <div className="space-y-1.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-foreground">
              Runs automatically
            </p>
            <ul className="space-y-1 text-[11px] text-muted-foreground">
              <li className="flex items-start gap-2">
                <Check className="mt-0.5 size-3 shrink-0 text-done" aria-hidden="true" />
                <span>Create, update, complete, and reschedule tasks, notes, reminders, and projects.</span>
              </li>
              <li className="flex items-start gap-2">
                <Check className="mt-0.5 size-3 shrink-0 text-done" aria-hidden="true" />
                <span>Mark habits done, missed, or skipped and roll over monthly habit rosters.</span>
              </li>
              <li className="flex items-start gap-2">
                <Check className="mt-0.5 size-3 shrink-0 text-done" aria-hidden="true" />
                <span>Draft and revise Operations directly into your private drafts.</span>
              </li>
            </ul>
          </div>

          <div className="border-t border-border pt-2.5 space-y-1.5">
            <p className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-foreground">
              <ShieldCheck className="size-3.5 text-done" aria-hidden="true" />
              Always protected
            </p>
            <ul className="space-y-1 text-[11px] text-muted-foreground">
              <li>• Every applied action has <strong>24-hour 1-click Undo</strong>.</li>
              <li>
                • <strong>Still asks first</strong> for bulk archives (3+ items), changes in shared projects, Operations with
                Secret Scanner warnings, and anything right after reading web pages or collaborator content.
              </li>
              <li>• Panda-created Operations stay <strong>Private Drafts</strong> — only you can publish them in Builder.</li>
              <li>• Panda never deletes accounts or projects, invites members, or edits admin settings.</li>
            </ul>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <AlertDialogClose
            disabled={pending}
            className="mira-row inline-flex items-center justify-center rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            Keep Review Mode
          </AlertDialogClose>
          <AlertDialogClose
            value="confirm"
            disabled={pending}
            className="mira-row inline-flex items-center justify-center gap-1.5 rounded-md border border-primary bg-primary px-3 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            <Zap className="size-3.5" aria-hidden="true" />
            Enable Auto Mode
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
