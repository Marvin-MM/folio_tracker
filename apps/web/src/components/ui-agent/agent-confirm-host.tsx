"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
import { ShieldAlert } from "lucide-react";
import {
  getUiAgentBridge,
  type AgentConfirmRequest,
  type UiAgentBridgeController,
} from "@/lib/ui-agent/bridge";

interface PendingConfirmation {
  readonly request: AgentConfirmRequest;
  readonly resolve: (approved: boolean) => void;
}

export function AgentConfirmHost({
  bridge,
}: {
  bridge?: UiAgentBridgeController;
}) {
  const [pending, setPending] = useState<PendingConfirmation | null>(null);
  const activeRef = useRef<PendingConfirmation | null>(null);

  useEffect(() => {
    const controller = bridge ?? getUiAgentBridge();

    const unregister = controller.registerConfirmHandler((request) => {
      if (request.signal.aborted) {
        return Promise.resolve(false);
      }

      return new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (approved: boolean) => {
          if (settled) return;
          settled = true;
          request.signal.removeEventListener("abort", onAbort);
          if (activeRef.current?.resolve === finish) {
            activeRef.current = null;
            setPending(null);
          }
          resolve(approved);
        };

        const onAbort = () => finish(false);
        request.signal.addEventListener("abort", onAbort, { once: true });

        const next: PendingConfirmation = { request, resolve: finish };
        activeRef.current = next;
        setPending(next);
      });
    });

    return () => {
      unregister();
      activeRef.current?.resolve(false);
    };
  }, [bridge]);

  const isOpen = pending !== null;

  return (
    <AlertDialog
      open={isOpen}
      onOpenChange={(nextOpen, details) => {
        if (!nextOpen && activeRef.current) {
          activeRef.current.resolve(details.returnValue === "confirm");
        }
      }}
    >
      <AlertDialogBackdrop className="fixed inset-0 z-50 bg-foreground/35 transition-opacity duration-150 data-starting-style:opacity-0 data-ending-style:opacity-0" />
      <AlertDialogContent
        data-agent-hidden
        className="fixed top-1/2 left-1/2 z-50 w-[min(calc(100vw-2rem),26rem)] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-card p-4 text-card-foreground shadow-lg transition-[opacity,transform] duration-150 data-starting-style:scale-95 data-starting-style:opacity-0 data-ending-style:scale-95 data-ending-style:opacity-0"
      >
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border border-reminder/35 bg-reminder/10 text-reminder">
            <ShieldAlert className="size-4" aria-hidden="true" />
          </div>
          <div className="min-w-0 flex-1 space-y-1">
            <AlertDialogTitle className="text-sm font-semibold text-foreground">
              {pending?.request.title ?? "Confirm assistant action"}
            </AlertDialogTitle>
            <AlertDialogDescription className="text-xs leading-relaxed text-muted-foreground">
              {pending?.request.description ?? ""}
            </AlertDialogDescription>
          </div>
        </div>

        <div className="mt-4 flex items-center justify-end gap-2">
          <AlertDialogClose className="mira-row inline-flex items-center justify-center rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            Decline
          </AlertDialogClose>
          <AlertDialogClose
            value="confirm"
            className="mira-row inline-flex items-center justify-center rounded-md border border-primary bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            Approve action
          </AlertDialogClose>
        </div>
      </AlertDialogContent>
    </AlertDialog>
  );
}
