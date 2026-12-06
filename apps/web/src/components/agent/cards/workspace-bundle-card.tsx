"use client";

import { formatInTimeZone } from "date-fns-tz";
import type { WorkspaceBundleChange, WorkspaceBundleProposal } from "@repo/contracts";
import type { ClientProposalRuntimeState } from "../use-agent-chat";
import { ProposalCardFooter } from "./proposal-card-footer";

function title(change: WorkspaceBundleChange) {
  switch (change.kind) {
    case "project.create": return `New project · ${change.name}`;
    case "project.update": return `Edit project · ${change.projectName}`;
    case "task.create": return `New task · ${change.title}`;
    case "task.update": return `Edit task · ${change.taskTitle}`;
    case "note.create": return `New note · ${change.title}`;
    case "note.update": return `Edit note · ${change.noteTitle}`;
    case "reminder.schedule": return `Reminder for ${change.targetType} · ${change.targetTitle}`;
    case "reminder.reschedule": return `Reschedule ${change.targetType} reminder · ${change.targetTitle}`;
    case "reminder.cancel": return `Cancel ${change.targetType} reminder · ${change.targetTitle}`;
    case "habit.create": return `New habit · ${change.title}`;
    case "habit.update": return `Edit habit · ${change.habitTitle}`;
    case "habit.check_in": return `Habit check-in · ${change.dateKey} (${change.entries.length})`;
    case "operation.create_draft": return `New private Operation draft · ${change.title}`;
    case "operation.revise_draft": return `Revise Operation · ${change.operationTitle}`;
  }
}

function details(change: WorkspaceBundleChange, timezone: string) {
  const stamp = (ms: number) => formatInTimeZone(ms, timezone, "EEE, MMM d, yyyy · HH:mm zzz");
  return [
    "projectName" in change && change.kind !== "project.update" && change.projectName && `Project · ${change.projectName}`,
    "linkedProjectName" in change && change.linkedProjectName && `Project · ${change.linkedProjectName}`,
    change.kind === "project.update" && change.name && `New name · ${change.name}`,
    (change.kind === "task.update" || change.kind === "note.update" || change.kind === "habit.update") && change.title && `New title · ${change.title}`,
    "description" in change && change.description !== undefined &&
      (change.description || (change.kind.endsWith(".update") && "Clear description")),
    "assigneeId" in change && change.assigneeId !== undefined &&
      (change.assigneeId ? `Assignee · ${change.assigneeName ?? "Me"}` : change.kind === "task.update" && "Unassign task"),
    "status" in change && change.status && `Status · ${change.status.replace("_", " ")}`,
    "priority" in change && change.priority && `Priority · ${change.priority}`,
    "cadenceType" in change && change.cadenceType && `Cadence · ${change.cadenceType.replace("_", " ")}`,
    "preferredTime" in change && change.preferredTime && `Preferred time · ${change.preferredTime}`,
    "dueAtUtcMs" in change && change.dueAtUtcMs !== undefined &&
      (change.dueAtUtcMs ? `Due · ${stamp(change.dueAtUtcMs)}` : change.kind === "task.update" && "Clear due date"),
    "remindAtUtcMs" in change && change.remindAtUtcMs && `Remind · ${stamp(change.remindAtUtcMs)}`,
    "tags" in change && Array.isArray(change.tags) && change.tags.length > 0 && `Tags · ${change.tags.join(", ")}`,
    "append" in change && change.append && `Append · ${change.append}`,
    "content" in change && change.content !== undefined &&
      (change.content ? `${change.kind === "note.update" ? "Replace content · " : ""}${change.content}`
        : change.kind === "note.update" && "Clear note content"),
    change.kind === "habit.check_in" && change.entries.map((e) => `${e.habitTitle ?? "Habit"}: ${e.status}`).join(" · "),
    change.kind === "operation.create_draft" && `${change.steps.length} ${change.steps.length === 1 ? "step" : "steps"} · private draft`,
    change.kind === "operation.revise_draft" && [
      change.metadata?.title && `New title · ${change.metadata.title}`,
      change.changes.length > 0 && `${change.changes.length} step ${change.changes.length === 1 ? "revision" : "revisions"}`,
    ].filter(Boolean).join(" · "),
  ].filter((value): value is string => typeof value === "string" && value.length > 0);
}

export function WorkspaceBundleCard({ payload, state, onApprove, onReject, onUndo }: {
  payload: WorkspaceBundleProposal;
  state: ClientProposalRuntimeState;
  onApprove: () => void;
  onReject: () => void;
  onUndo: (actionLogId: string) => void;
}) {
  const count = payload.changes.length;
  return (
    <article aria-label="Workspace plan" className="space-y-2 rounded-lg border border-border bg-card p-3 text-xs">
      <h3 className="font-semibold">Workspace plan</h3>
      <ol className="divide-y divide-border">
        {payload.changes.map((change) => (
          <li key={change.id} className="space-y-0.5 py-2">
            <p className="font-medium wrap-anywhere">{title(change)}</p>
            {details(change, payload.timezone).map((detail, index) => (
              <p key={`${change.id}-${index}-${detail}`} className="whitespace-pre-wrap wrap-anywhere text-muted-foreground">{detail}</p>
            ))}
          </li>
        ))}
      </ol>
      <ProposalCardFooter state={state} approveLabel={`Approve plan (${count})`} confirmPrompt="Apply every change in this plan?"
        onApprove={onApprove} onReject={onReject} onUndo={onUndo} />
    </article>
  );
}
