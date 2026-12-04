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

type OptionalChange = "assignment" | "dueDate" | "taskReminder" | "note" | "noteReminder";
type SkippedChanges = Partial<Record<OptionalChange, boolean>>;

function applySelection(action: TaskActionItem, skipped: SkippedChanges): TaskActionItem {
  const includeTask = action.selected !== false && action.includeTask !== false;
  const note = skipped.note ? undefined : action.note;
  return {
    ...action,
    selected: includeTask || Boolean(note),
    includeTask,
    assigneeId: includeTask && !skipped.assignment ? action.assigneeId : undefined,
    assigneeName: includeTask && !skipped.assignment ? action.assigneeName : undefined,
    dueAtUtcMs: includeTask && !skipped.dueDate ? action.dueAtUtcMs : undefined,
    remindAtUtcMs: includeTask && !skipped.taskReminder ? action.remindAtUtcMs : undefined,
    note: note && { ...note, remindAtUtcMs: skipped.noteReminder ? undefined : note.remindAtUtcMs },
  };
}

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
          dueAtUtcMs: initialPayload.dueAtUtcMs,
          remindAtUtcMs: initialPayload.remindAtUtcMs,
        },
      ];
    }
    return [];
  });

  const [skippedChanges, setSkippedChanges] = useState<Record<string, SkippedChanges>>({});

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
          {initialPayload.projectName ? <p className="text-muted-foreground">Project · {initialPayload.projectName}</p> : null}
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

  const selectedActions = actions.map((action) => applySelection(action, skippedChanges[action.id] ?? {}));
  const showApplied = state.status === "executed" || state.status === "undoing" || state.status === "undone";
  const selectableDetails = initialPayload.proposalType === "task.actions";
  const selectedCount = selectableDetails ? selectedActions.reduce((count, action) =>
    count + Number(action.includeTask) + Number(action.kind === "create" ? Boolean(action.assigneeId) : action.assigneeId !== undefined) +
    Number(action.kind !== "reschedule" && (action.kind === "create" ? Boolean(action.dueAtUtcMs) : action.dueAtUtcMs !== undefined)) +
    Number(action.kind !== "attach_reminder" && Boolean(action.remindAtUtcMs)) +
    Number(Boolean(action.note)) + Number(Boolean(action.note?.remindAtUtcMs)), 0) : Number(selectedActions[0]?.includeTask);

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
        {selectableDetails && !isLocked ? (
          <div className="mt-2 flex flex-wrap gap-2">
            {["Select all", "Clear selection"].map((label) => (
              <button key={label} type="button" className="mira-row rounded px-1 text-xs text-foreground underline underline-offset-2"
                onClick={() => {
                  const selected = label === "Select all";
                  setActions((rows) => rows.map((row) => ({ ...row, selected, includeTask: selected })));
                  setSkippedChanges(Object.fromEntries(actions.map(({ id }) => [id, { note: !selected }])));
                }}
              >{label}</button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="space-y-1.5">
        {(showApplied ? selectedActions.filter(({ selected }) => selected) : actions).map((action) => {
          const zone = action.timezone || timezone;
          const due = formatReminderStamp(action.dueAtUtcMs, zone);
          const reminder = formatReminderStamp(action.remindAtUtcMs, zone);
          const noteReminder = formatReminderStamp(action.note?.remindAtUtcMs, zone);
          const skipped = skippedChanges[action.id] ?? {};
          const taskSelected = action.selected !== false && action.includeTask !== false;
          const choice = (field: OptionalChange, label: string, disabled = false) =>
            selectableDetails && !isLocked ? (
              <AgentCheckbox
                label={label}
                checked={!skipped[field] && !disabled}
                disabled={disabled}
                onCheckedChange={(checked) => setSkippedChanges((current) => ({
                  ...current,
                  [action.id]: { ...current[action.id], [field]: checked !== true },
                }))}
              />
            ) : <p>{label}</p>;
          return (
            <div
              key={action.id}
              className="flex items-start justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-2"
            >
              <div className="min-w-0 space-y-1.5">
                {showApplied && !taskSelected ? null : <AgentCheckbox
                  label={action.title}
                  checked={taskSelected}
                  disabled={isLocked}
                  onCheckedChange={(checked) => {
                    setActions((prev) =>
                      prev.map((row) => row.id === action.id ? { ...row, selected: checked === true, includeTask: checked === true } : row)
                    );
                  }}
                />}
                <div className="space-y-1.5 pl-6 text-[11px] text-muted-foreground">
                  {action.projectName ? <p>Project · {action.projectName}</p> : null}
                  {(action.kind === "create" ? Boolean(action.assigneeId) : action.assigneeId !== undefined)
                    ? choice("assignment", `Assignee · ${action.assigneeName ?? action.assigneeId ?? "Unassigned"}`, !taskSelected) : null}
                  {taskSelected && action.description ? <p className="whitespace-pre-wrap break-words">{action.description}</p> : null}
                  {action.kind === "reschedule" ? <p>{due ? `Due · ${due}` : "Clear due date"}</p> :
                    due || (action.kind !== "create" && action.dueAtUtcMs === null)
                      ? choice("dueDate", due ? `Due · ${due}` : "Clear due date", !taskSelected) : null}
                  {reminder && action.kind === "attach_reminder" ? <p>Task reminder · {reminder}</p> : null}
                  {reminder && action.kind !== "attach_reminder" ? choice("taskReminder", `Task reminder · ${reminder}`, !taskSelected) : null}
                  {action.note ? (
                    <div className="space-y-1 border-l border-border pl-2">
                      {choice("note", `Note · ${action.note.title}`)}
                      {action.note.content ? <p className="whitespace-pre-wrap break-words">{action.note.content}</p> : null}
                      {noteReminder ? choice("noteReminder", `Note reminder · ${noteReminder}`, Boolean(skipped.note)) : null}
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                <Badge
                  variant="outline"
                  className="h-4 px-1.5 text-[10px] capitalize"
                >
                  {showApplied && !taskSelected ? "note" : action.kind.replace("_", " ")}
                </Badge>
              </div>
            </div>
          );
        })}
      </div>

      <ProposalCardFooter
        state={state}
        approveLabel={`Approve selected (${selectedCount})`}
        confirmPrompt={`Apply ${selectedCount} selected workspace changes?`}
        disabled={selectedCount === 0}
        onApprove={() => {
          if (initialPayload.proposalType === "task.actions") {
            onApprove({
              ...initialPayload,
              actions: selectedActions,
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
