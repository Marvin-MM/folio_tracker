"use client";

import { useState } from "react";
import {
  BookOpenCheck,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  Lock,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import type {
  AgentProposalPayload,
  CreateOperationDraftProposal,
} from "@repo/contracts";
import { Badge } from "@/components/ui/badge";
import type { ClientProposalRuntimeState } from "../use-agent-chat";
import { ProposalCardFooter } from "./proposal-card-footer";

export interface OperationDraftCardProps {
  readonly proposalId: string;
  readonly initialPayload: CreateOperationDraftProposal;
  readonly state: ClientProposalRuntimeState;
  readonly onApprove: (editedPayload: AgentProposalPayload) => void;
  readonly onReject: () => void;
  readonly onUndo: (actionLogId: string) => void;
}

function formatTimer(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m > 0 && s > 0) return `${m}m ${s}s`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

export function OperationDraftCard({
  proposalId,
  initialPayload,
  state,
  onApprove,
  onReject,
  onUndo,
}: OperationDraftCardProps) {
  const [stepsExpanded, setStepsExpanded] = useState(true);
  const findingsCount = initialPayload.secretScanFindings.length;

  return (
    <div
      data-testid={`proposal-card-${proposalId}`}
      className="space-y-3 rounded-lg border border-border bg-card p-3 text-xs"
    >
      {/* Header */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            <BookOpenCheck
              className="size-3.5 text-reminder"
              aria-hidden="true"
            />
            <span>Operation Draft</span>
          </div>
          <div className="flex items-center gap-1">
            <Badge
              variant="outline"
              className="h-5 px-1.5 text-[10px] capitalize"
            >
              {initialPayload.domain}
            </Badge>
            <Badge
              variant="outline"
              className="h-5 gap-1 border-border bg-background px-1.5 text-[10px] text-muted-foreground"
            >
              <Lock className="size-2.5" aria-hidden="true" />
              Private
            </Badge>
          </div>
        </div>
        <p className="text-sm font-semibold text-foreground">
          {initialPayload.title}
        </p>
        <p className="text-[11px] text-muted-foreground">
          {initialPayload.summary}
        </p>
      </div>

      {/* Secret Scanner Status */}
      {findingsCount > 0 ? (
        <div className="flex items-start gap-2 rounded-md border border-overdue/40 bg-overdue/10 px-2.5 py-2 text-[11px] text-overdue">
          <ShieldAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <div>
            <p className="font-medium">
              Secret Scanner flagged {findingsCount} potential secret
              {findingsCount === 1 ? "" : "s"}
            </p>
            <p className="text-foreground/85">
              Saved strictly as Private — convert flagged tokens to Secret
              variables in the Builder before sharing.
            </p>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-1.5 rounded-md border border-done/35 bg-done/10 px-2.5 py-1.5 text-[11px] text-done">
          <ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />
          <span>Secret Scanner passed · zero hardcoded secrets</span>
        </div>
      )}

      {/* Variable Pills */}
      {initialPayload.variables.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {initialPayload.variables.map((v) => (
            <span
              key={v.key}
              className="mono-tabular inline-flex items-center gap-1 rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-foreground"
            >
              {v.type === "secret" ? (
                <Lock
                  className="size-2.5 text-overdue"
                  aria-label="Secret variable"
                />
              ) : null}
              {`{{${v.key}}}`}
            </span>
          ))}
        </div>
      ) : null}

      {/* Collapsible Step Preview */}
      <div className="rounded-md border border-border bg-background">
        <button
          type="button"
          onClick={() => setStepsExpanded((prev) => !prev)}
          className="flex w-full items-center justify-between px-2.5 py-2 text-left text-[11px] font-medium text-foreground hover:bg-muted/50"
        >
          <span>Steps ({initialPayload.steps.length})</span>
          {stepsExpanded ? (
            <ChevronDown className="size-3.5 text-muted-foreground" />
          ) : (
            <ChevronRight className="size-3.5 text-muted-foreground" />
          )}
        </button>
        {stepsExpanded ? (
          <ol className="divide-y divide-border border-t border-border">
            {initialPayload.steps.map((step, idx) => (
              <li key={`${step.title}-${idx}`} className="space-y-1 px-2.5 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    <span className="mono-tabular mr-1.5 text-muted-foreground">
                      {idx + 1}.
                    </span>
                    {step.title}
                  </span>
                  {step.timerSeconds ? (
                    <span className="mono-tabular inline-flex shrink-0 items-center gap-0.5 rounded border border-reminder/35 bg-reminder/10 px-1.5 py-0.5 text-[10px] text-reminder">
                      <Clock className="size-2.5" aria-hidden="true" />
                      {formatTimer(step.timerSeconds)}
                    </span>
                  ) : null}
                </div>
                {step.verificationCue ? (
                  <p className="text-[11px] text-done">
                    ✓ Verify: {step.verificationCue}
                  </p>
                ) : null}
              </li>
            ))}
          </ol>
        ) : null}
      </div>

      {/* Citations */}
      {initialPayload.citations.length > 0 ? (
        <div className="space-y-1">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Sources
          </p>
          <div className="flex flex-wrap gap-1.5">
            {initialPayload.citations.map((cite) => (
              <a
                key={cite.url}
                href={cite.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex max-w-full items-center gap-1 rounded border border-border bg-background px-2 py-0.5 text-[10px] text-muted-foreground hover:text-foreground"
              >
                <span className="truncate max-w-[180px]">{cite.title}</span>
                <ExternalLink className="size-2.5 shrink-0" aria-hidden="true" />
              </a>
            ))}
          </div>
        </div>
      ) : null}

      <ProposalCardFooter
        state={state}
        approveLabel="Save as Private Draft & Open in Builder"
        confirmPrompt={`Save "${initialPayload.title}" as a private Operation draft?`}
        onApprove={() =>
          onApprove({
            ...initialPayload,
            visibility: "private",
          })
        }
        onReject={onReject}
        onUndo={onUndo}
      />
    </div>
  );
}
