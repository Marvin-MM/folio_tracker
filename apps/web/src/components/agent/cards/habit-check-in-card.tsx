"use client";

import { useState } from "react";
import { formatInTimeZone } from "date-fns-tz";
import { Bell, CalendarCheck2 } from "lucide-react";
import type {
  AgentProposalPayload,
  HabitCheckInEntry,
  HabitCheckInProposal,
} from "@repo/contracts";
import { AgentCheckbox, AgentInput, HabitStatusPicker } from "@/components/ui-agent";
import { MAX_AGENT_HABIT_NOTE_LENGTH } from "@repo/contracts";
import type { HabitPickerStatus } from "@/components/ui-agent/habit-status-picker.primitive";
import type { ClientProposalRuntimeState } from "../use-agent-chat";
import { ProposalCardFooter } from "./proposal-card-footer";

export interface HabitCheckInCardProps {
  readonly proposalId: string;
  readonly summary: string;
  readonly initialPayload: HabitCheckInProposal;
  readonly state: ClientProposalRuntimeState;
  readonly onApprove: (editedPayload: AgentProposalPayload) => void;
  readonly onReject: () => void;
  readonly onUndo: (actionLogId: string) => void;
}

function formatTimeShort(ms: number | null | undefined, tz: string): string {
  if (!ms) return "20:00";
  try {
    return formatInTimeZone(ms, tz, "HH:mm");
  } catch {
    return formatInTimeZone(ms, "UTC", "HH:mm");
  }
}

export function HabitCheckInCard({
  proposalId,
  summary,
  initialPayload,
  state,
  onApprove,
  onReject,
  onUndo,
}: HabitCheckInCardProps) {
  const [entries, setEntries] = useState<HabitCheckInEntry[]>(
    initialPayload.entries
  );
  const isLocked = state.status !== "pending";
  const [excluded, setExcluded] = useState<string[]>([]);
  const selectedEntries = entries.filter((entry) => !excluded.includes(entry.habitId));
  const showApplied = state.status === "executed" || state.status === "undoing" || state.status === "undone";

  const updateEntry = (
    habitId: string,
    patch: Partial<HabitCheckInEntry>
  ) => {
    setEntries((prev) =>
      prev.map((item) =>
        item.habitId === habitId ? { ...item, ...patch } : item
      )
    );
  };

  return (
    <div
      data-testid={`proposal-card-${proposalId}`}
      className="space-y-3 rounded-lg border border-border bg-card p-3 text-xs"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            <CalendarCheck2 className="size-3.5 text-done" aria-hidden="true" />
            <span>Habit Check-In</span>
          </div>
          <p className="mt-0.5 text-xs font-medium text-foreground">{summary}</p>
        </div>
        <span className="mono-tabular shrink-0 rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground">
          {initialPayload.dateKey}
        </span>
      </div>

      <div className="space-y-2.5">
        {(showApplied ? selectedEntries : entries).map((entry) => (
          <div
            key={entry.habitId}
            className="space-y-2 rounded-md border border-border bg-background p-2.5"
          >
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              {!isLocked && entries.length > 1 ? (
                <AgentCheckbox label={entry.habitTitle} checked={!excluded.includes(entry.habitId)}
                  onCheckedChange={(checked) => setExcluded((current) =>
                    checked ? current.filter((id) => id !== entry.habitId) : [...current, entry.habitId])}
                />
              ) : <span className="font-medium text-foreground">{entry.habitTitle}</span>}
              {entry.status === "remind_later" ? (
                <span className="mono-tabular inline-flex items-center gap-1 rounded border border-reminder/35 bg-reminder/10 px-1.5 py-0.5 text-[10px] font-medium text-reminder">
                  <Bell className="size-2.5" aria-hidden="true" />
                  Remind at{" "}
                  {formatTimeShort(entry.remindAtUtcMs, initialPayload.timezone)}
                </span>
              ) : null}
            </div>

            <HabitStatusPicker
              aria-label={`Status for ${entry.habitTitle}`}
              value={entry.status as HabitPickerStatus}
              includeRemindLater={entries.some((item) => item.status === "remind_later")}
              disabled={isLocked || excluded.includes(entry.habitId)}
              onValueChange={(nextStatus) => {
                if (nextStatus) {
                  updateEntry(entry.habitId, { status: nextStatus });
                }
              }}
            />

            {entry.reasoning ? (
              <p className="text-[11px] text-muted-foreground">
                {entry.reasoning}
              </p>
            ) : null}

            <AgentInput
              label={`Micro-note for ${entry.habitTitle}`}
              hideLabel
              disabled={isLocked || excluded.includes(entry.habitId)}
              value={entry.note ?? ""}
              maxLength={MAX_AGENT_HABIT_NOTE_LENGTH}
              onValueChange={(nextNote) =>
                updateEntry(entry.habitId, {
                  note: nextNote.trim().length > 0 ? nextNote : null,
                })
              }
              placeholder="Optional micro-note (e.g. Learned meaning of 'Polyglot')…"
              className="h-8 bg-card text-[11px]"
            />
          </div>
        ))}
      </div>

      <ProposalCardFooter
        state={state}
        approveLabel={entries.length === 1 ? "Approve Check-In" : `Approve selected (${selectedEntries.length})`}
        disabled={selectedEntries.length === 0}
        confirmPrompt="Apply these habit check-in updates?"
        onApprove={() =>
          onApprove({
            ...initialPayload,
            entries: selectedEntries,
          })
        }
        onReject={onReject}
        onUndo={onUndo}
      />
    </div>
  );
}
