"use client";

import { useState } from "react";
import { formatInTimeZone } from "date-fns-tz";
import { Bell, CheckSquare, FileText } from "lucide-react";
import type {
  AgentProposalPayload,
  TaskActionItem,
} from "@repo/contracts";
import { AgentCheckbox } from "@/components/ui-agent";
import { Badge } from "@/components/ui/badge";
import type { ClientProposalRuntimeState } from "../use-agent-chat";
import { ProposalCardFooter } from "./proposal-card-footer";

type TaskOrNotePayload = Extract<
  AgentProposalPayload,
  | { proposalType: "task.actions" }
  | { proposalType: "task.create" }
  | { proposalType: "note.create" }
>;

export interface TaskAndNoteProposalCardProps {
  readonly proposalId: string;
  readonly summary: string;
  readonly initialPayload: TaskOrNotePayload;
  readonly timezone: string;
  readonly state: ClientProposalRuntimeState;
  readonly onApprove: (editedPayload: AgentProposalPayload) => void;
  readonly onReject: () => void;
  readonly onUndo: (actionLogId: string) => void;
}

function formatReminderStamp(
  ms: number | null | undefined,
  tz: string
): string | null {
  if (!ms) return null;
  try {
    return formatInTimeZone(ms, tz, "EEE, MMM d · HH:mm");
  } catch {
    return formatInTimeZone(ms, "UTC", "EEE, MMM d · HH:mm");
  }
}

export function TaskAndNoteProposalCard({
  proposalId,
  summary,
  initialPayload,
  timezone,
  state,
  onApprove,
  onReject,
  onUndo,
}: TaskAndNoteProposalCardProps) {
  const isLocked = state.status !== "pending";

  const [actions, setActions] = useState<TaskActionItem[]>(() => {
    if (initialPayload.proposalType === "task.actions") {
      return initialPayload.actions;
    }
    if (initialPayload.proposalType === "task.create") {
      return [
        {
          id: "single-task",
          kind: "create",
          selected: true,
          title: initialPayload.title,
          description: initialPayload.description ?? null,
          projectId: initialPayload.projectId ?? null,
          priority: initialPayload.priority,
          dueAtUtcMs: initialPayload.dueAtUtcMs ?? null,
          remindAtUtcMs: initialPayload.remindAtUtcMs ?? null,
        },
      ];
    }
    return [];
  });

  if (initialPayload.proposalType === "note.create") {
    const remLabel = formatReminderStamp(
      initialPayload.remindAtUtcMs,
      initialPayload.timezone || timezone
    );

    return (
      <div
        data-testid={`proposal-card-${proposalId}`}
        className="space-y-3 rounded-lg border border-border bg-card p-3 text-xs"
      >
        <div className="space-y-1">
          <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
            <FileText className="size-3.5 text-foreground" aria-hidden="true" />
            <span>Draft Note</span>
          </div>
          <p className="font-semibold text-foreground">{initialPayload.title}</p>
          {initialPayload.content ? (
            <p className="line-clamp-4 whitespace-pre-wrap rounded-md border border-border bg-background p-2 text-[11px] text-muted-foreground">
              {initialPayload.content}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            {initialPayload.tags.map((tag) => (
              <Badge
                key={tag}
                variant="outline"
                className="h-5 px-1.5 text-[10px] font-normal"
              >
                #{tag}
              </Badge>
            ))}
            {remLabel ? (
              <span className="mono-tabular inline-flex items-center gap-1 rounded border border-reminder/35 bg-reminder/10 px-1.5 py-0.5 text-[10px] font-medium text-reminder">
                <Bell className="size-2.5" aria-hidden="true" />
                {remLabel}
              </span>
            ) : null}
          </div>
        </div>

        <ProposalCardFooter
          state={state}
          approveLabel="Save Note"
          confirmPrompt={`Create note "${initialPayload.title}"?`}
          onApprove={() => onApprove(initialPayload)}
          onReject={onReject}
          onUndo={onUndo}
        />
      </div>
    );
  }

  const selectedCount = actions.filter((a) => a.selected !== false).length;

  return (
    <div
      data-testid={`proposal-card-${proposalId}`}
      className="space-y-3 rounded-lg border border-border bg-card p-3 text-xs"
    >
      <div>
        <div className="flex items-center gap-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
          <CheckSquare className="size-3.5 text-foreground" aria-hidden="true" />
          <span>Task Actions</span>
        </div>
        <p className="mt-0.5 font-medium text-foreground">{summary}</p>
      </div>

      <div className="space-y-1.5">
        {actions.map((action) => {
          const stamp = formatReminderStamp(
            action.remindAtUtcMs ?? action.dueAtUtcMs,
            action.timezone || timezone
          );
          return (
            <div
              key={action.id}
              className="flex items-start justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-2"
            >
              <AgentCheckbox
                label={action.title}
                checked={action.selected !== false}
                disabled={isLocked}
                onCheckedChange={(checked) => {
                  setActions((prev) =>
                    prev.map((row) =>
                      row.id === action.id
                        ? { ...row, selected: checked === true }
                        : row
                    )
                  );
                }}
              />
              <div className="flex shrink-0 flex-col items-end gap-1">
                <Badge
                  variant="outline"
                  className="h-4 px-1.5 text-[10px] capitalize"
                >
                  {action.kind.replace("_", " ")}
                </Badge>
                {stamp ? (
                  <span className="mono-tabular inline-flex items-center gap-1 rounded border border-reminder/35 bg-reminder/10 px-1.5 py-0.5 text-[10px] font-medium text-reminder">
                    <Bell className="size-2.5" aria-hidden="true" />
                    {stamp}
                  </span>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      <ProposalCardFooter
        state={state}
        approveLabel={`Approve (${selectedCount})`}
        confirmPrompt={`Apply ${selectedCount} selected task action(s)?`}
        disabled={selectedCount === 0}
        onApprove={() => {
          if (initialPayload.proposalType === "task.actions") {
            onApprove({
              ...initialPayload,
              actions,
            });
          } else {
            onApprove(initialPayload);
          }
        }}
        onReject={onReject}
        onUndo={onUndo}
      />
    </div>
  );
}
