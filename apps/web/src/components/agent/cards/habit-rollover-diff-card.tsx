"use client";

import { useState } from "react";
import {
  AlertTriangle,
  Archive,
  Check,
  Plus,
  Repeat2,
} from "lucide-react";
import type {
  AgentProposalPayload,
  HabitMonthRolloverProposal,
} from "@repo/contracts";
import { AgentSelect } from "@/components/ui-agent";
import { Badge } from "@/components/ui/badge";
import type { ClientProposalRuntimeState } from "../use-agent-chat";
import { ProposalCardFooter } from "./proposal-card-footer";

export interface HabitRolloverDiffCardProps {
  readonly proposalId: string;
  readonly summary: string;
  readonly initialPayload: HabitMonthRolloverProposal;
  readonly state: ClientProposalRuntimeState;
  readonly onApprove: (editedPayload: AgentProposalPayload) => void;
  readonly onReject: () => void;
  readonly onUndo: (actionLogId: string) => void;
}

const CADENCE_OPTIONS = [
  { value: "daily", label: "Daily" },
  { value: "specific_days", label: "Specific Days" },
  { value: "weekly_target", label: "Weekly Target" },
] as const;

export function HabitRolloverDiffCard({
  proposalId,
  summary,
  initialPayload,
  state,
  onApprove,
  onReject,
  onUndo,
}: HabitRolloverDiffCardProps) {
  const [addItems, setAddItems] = useState(initialPayload.add);
  const isLocked = state.status !== "pending";

  return (
    <div
      data-testid={`proposal-card-${proposalId}`}
      className="space-y-3 rounded-lg border border-border bg-card p-3 text-xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            <Repeat2 className="size-3.5 text-done" aria-hidden="true" />
            <span>Monthly Habit Rollover</span>
          </div>
          <p className="mt-0.5 font-medium text-foreground">{summary}</p>
        </div>
        <span className="mono-tabular shrink-0 rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground">
          {initialPayload.sourceYearMonth} → {initialPayload.targetYearMonth}
        </span>
      </div>

      {/* Unmatched warnings */}
      {initialPayload.unmatchedWarnings.length > 0 ? (
        <div
          role="alert"
          className="space-y-1 rounded-md border border-reminder/40 bg-reminder/10 px-2.5 py-2 text-[11px] text-reminder"
        >
          <div className="flex items-center gap-1.5 font-medium">
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
            <span>Unmatched habit names</span>
          </div>
          <ul className="list-disc pl-4 text-foreground/90">
            {initialPayload.unmatchedWarnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {/* Keeping */}
      {initialPayload.keep.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Keeping ({initialPayload.keep.length})
          </p>
          <div className="flex flex-wrap gap-1.5">
            {initialPayload.keep.map((item) => (
              <Badge
                key={item.habitId}
                variant="outline"
                className="gap-1 border-done/35 bg-done/10 px-2 py-0.5 text-[11px] font-normal text-foreground"
              >
                <Check className="size-2.5 text-done" aria-hidden="true" />
                {item.title}
              </Badge>
            ))}
          </div>
        </div>
      ) : null}

      {/* Adding (with editable cadence AgentSelect) */}
      {addItems.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Adding ({addItems.length})
          </p>
          <div className="space-y-1.5">
            {addItems.map((item, idx) => (
              <div
                key={`${item.title}-${idx}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <Plus
                    className="size-3 shrink-0 text-done"
                    aria-hidden="true"
                  />
                  <span className="truncate font-medium text-foreground">
                    {item.title}
                  </span>
                </div>
                <AgentSelect
                  label={`Cadence for ${item.title}`}
                  hideLabel
                  disabled={isLocked}
                  value={item.cadence}
                  options={CADENCE_OPTIONS}
                  onValueChange={(nextCadence) => {
                    if (
                      nextCadence === "daily" ||
                      nextCadence === "specific_days" ||
                      nextCadence === "weekly_target"
                    ) {
                      setAddItems((prev) =>
                        prev.map((row, rowIdx) =>
                          rowIdx === idx
                            ? { ...row, cadence: nextCadence }
                            : row
                        )
                      );
                    }
                  }}
                  triggerClassName="h-7 min-w-[118px] bg-card text-[11px]"
                />
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {/* Archiving (preserving historical logs) */}
      {initialPayload.archive.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Archiving ({initialPayload.archive.length} · past logs preserved)
          </p>
          <div className="flex flex-wrap gap-1.5">
            {initialPayload.archive.map((item) => (
              <Badge
                key={item.habitId}
                variant="outline"
                className="gap-1 border-border bg-muted/60 px-2 py-0.5 text-[11px] font-normal text-muted-foreground"
              >
                <Archive className="size-2.5" aria-hidden="true" />
                {item.title}
              </Badge>
            ))}
          </div>
        </div>
      ) : null}

      <ProposalCardFooter
        state={state}
        approveLabel="Apply Rollover"
        confirmPrompt={`Apply habit rollover into ${initialPayload.targetYearMonth}?`}
        onApprove={() =>
          onApprove({
            ...initialPayload,
            add: addItems,
          })
        }
        onReject={onReject}
        onUndo={onUndo}
      />
    </div>
  );
}
