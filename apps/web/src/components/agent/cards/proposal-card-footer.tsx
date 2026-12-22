"use client";

import Link from "next/link";
import {
  ArrowUpRight,
  CheckCircle2,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ClientProposalRuntimeState } from "../use-agent-chat";

export interface ProposalCardFooterProps {
  readonly state: ClientProposalRuntimeState;
  readonly approveLabel: string;
  readonly confirmPrompt: string;
  readonly disabled?: boolean;
  readonly onApprove: () => void;
  readonly onReject: () => void;
  readonly onUndo: (actionLogId: string) => void;
}

export function ProposalCardFooter({
  state,
  approveLabel,
  confirmPrompt,
  disabled = false,
  onApprove,
  onReject,
  onUndo,
}: ProposalCardFooterProps) {
  if (state.status === "executed" || state.status === "undoing") {
    return (
      <div className="space-y-1.5 border-t border-border pt-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1.5 text-xs font-medium text-done">
            <CheckCircle2 className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{state.automatic ? "Auto-applied" : "Applied"}</span>
            {state.summary ? (
              <span className="font-normal text-muted-foreground">
                · {state.summary}
              </span>
            ) : null}
          </div>
          <div className="flex items-center gap-1.5">
            {state.createdEntityUrl ? (
              <Button
                asChild
                size="sm"
                variant="outline"
                className="h-7 gap-1 px-2 text-[11px]"
              >
                <Link href={state.createdEntityUrl}>
                  {state.createdEntityUrl.startsWith("/app/operations/") ? "Open Draft in Builder" : "Open project"}
                  <ArrowUpRight className="size-3" aria-hidden="true" />
                </Link>
              </Button>
            ) : null}
            {state.actionLogId ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={state.status === "undoing"}
                onClick={() => onUndo(state.actionLogId!)}
                className="h-11 gap-1 border-border bg-background px-2 text-[11px] text-foreground md:h-7"
              >
                {state.status === "undoing" ? (
                  <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                ) : (
                  <RotateCcw className="size-3" aria-hidden="true" />
                )}
                Undo
              </Button>
            ) : null}
          </div>
        </div>
        {state.error ? (
          <p className="text-[11px] text-overdue">{state.error}</p>
        ) : null}
      </div>
    );
  }

  if (state.status === "undone") {
    return (
      <div className="flex items-center gap-1.5 border-t border-border pt-2 text-[11px] text-muted-foreground">
        <RotateCcw className="size-3 shrink-0" aria-hidden="true" />
        <span>Undone · {state.summary ?? "Previous state restored"}</span>
      </div>
    );
  }

  if (state.status === "rejected" || state.status === "expired") {
    return (
      <div className="flex items-center gap-1.5 border-t border-border pt-2 text-[11px] text-muted-foreground">
        <X className="size-3 shrink-0" aria-hidden="true" />
        <span>
          {state.status === "expired"
            ? "Expired — ask the assistant to create a fresh proposal."
            : "Dismissed without changes."}
        </span>
      </div>
    );
  }

  const isExecuting = state.status === "executing";

  return (
    <div className="space-y-2 border-t border-border pt-2.5">
      {state.riskTier === "B" || state.reviewReason ? (
        <div className="flex items-start gap-1.5 text-[11px] text-muted-foreground" data-testid="review-reason">
          {state.riskTier === "B" ? (
            <span className="shrink-0 rounded border border-reminder/40 bg-reminder/10 px-1 py-px text-[10px] font-medium text-reminder">
              Always reviewed
            </span>
          ) : null}
          {state.reviewReason ? <p>{state.reviewReason}</p> : null}
        </div>
      ) : null}
      {state.error ? (
        <p className="text-[11px] text-overdue">{state.error}</p>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={isExecuting}
          onClick={onReject}
          className="h-9 px-2.5 text-xs md:h-7"
        >
          Reject
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={disabled || isExecuting}
          data-agent-confirm={confirmPrompt}
          onClick={onApprove}
          className="h-9 gap-1.5 px-3 text-xs md:h-7"
        >
          {isExecuting ? (
            <Loader2 className="size-3 animate-spin" aria-hidden="true" />
          ) : null}
          {isExecuting ? "Applying…" : approveLabel}
        </Button>
      </div>
    </div>
  );
}
