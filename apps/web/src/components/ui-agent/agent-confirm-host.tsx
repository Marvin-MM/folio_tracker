"use client";

import { useEffect, useRef, useState } from "react";
import { AlertDialog } from "radix-ui";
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
  const [dialog, setDialog] = useState<{ open: boolean; request?: AgentConfirmRequest }>({ open: false });
  const activeRef = useRef<PendingConfirmation | null>(null);
  const returnFocus = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const controller = bridge ?? getUiAgentBridge();

    const unregister = controller.registerConfirmHandler((request) => {
      if (request.signal.aborted || activeRef.current) {
        return Promise.resolve(false);
      }

      returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      return new Promise<boolean>((resolve) => {
        let settled = false;
        const finish = (approved: boolean) => {
          if (settled) return;
          settled = true;
          request.signal.removeEventListener("abort", onAbort);
          if (activeRef.current?.resolve === finish) {
            activeRef.current = null;
            setDialog({ open: false, request });
          }
          resolve(approved);
        };

        const onAbort = () => finish(false);
        request.signal.addEventListener("abort", onAbort, { once: true });

        const next: PendingConfirmation = { request, resolve: finish };
        activeRef.current = next;
        setDialog({ open: true, request });
      });
    });

    return () => {
      unregister();
      activeRef.current?.resolve(false);
    };
  }, [bridge]);

  return (
    <AlertDialog.Root
      open={dialog.open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && activeRef.current) {
          activeRef.current.resolve(false);
        }
      }}
    >
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-[60] bg-black/45 dark:bg-black/75" />
        <AlertDialog.Content
          data-agent-hidden
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (activeRef.current) return;
            const target = returnFocus.current;
            returnFocus.current = null;
            if (target?.isConnected) target.focus({ preventScroll: true });
          }}
          className="fixed top-1/2 left-1/2 z-[60] w-[min(calc(100vw-2rem),26rem)] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-card p-4 text-card-foreground shadow-lg"
        >
          <div className="flex items-start gap-2.5">
            <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border border-reminder/35 bg-reminder/10 text-reminder">
              <ShieldAlert className="size-4" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <AlertDialog.Title className="text-sm font-semibold text-foreground">
                {dialog.request?.title ?? "Confirm assistant action"}
              </AlertDialog.Title>
              <AlertDialog.Description className="text-xs leading-relaxed text-muted-foreground">
                {dialog.request?.description ?? ""}
              </AlertDialog.Description>
            </div>
          </div>

          <div className="mt-4 flex items-center justify-end gap-2">
            <AlertDialog.Cancel className="mira-row inline-flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              Decline
            </AlertDialog.Cancel>
            <AlertDialog.Action
              onClick={() => activeRef.current?.resolve(true)}
              className="mira-row inline-flex min-h-11 items-center justify-center rounded-md border border-primary bg-primary px-3 text-xs font-medium text-primary-foreground transition-colors hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              Approve action
            </AlertDialog.Action>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
