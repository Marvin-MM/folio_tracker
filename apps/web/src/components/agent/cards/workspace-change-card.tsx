"use client";

import { useState } from "react";
import type { AgentProposalPayload } from "@repo/contracts";
import { AgentCheckbox } from "@/components/ui-agent";
import type { ClientProposalRuntimeState } from "../use-agent-chat";
import { ProposalCardFooter } from "./proposal-card-footer";

type Payload = Extract<AgentProposalPayload, {
  proposalType:
    | "operation.revise_draft"
    | "note.update"
    | "project.create"
    | "project.update"
    | "habit.create"
    | "habit.update"
    | "reminder.schedule"
    | "reminder.reschedule"
    | "reminder.cancel";
}>;

export function WorkspaceChangeCard({
  proposalId, payload, state, onApprove, onReject, onUndo,
}: {
  proposalId: string;
  payload: Payload;
  state: ClientProposalRuntimeState;
  onApprove: (payload: AgentProposalPayload) => void;
  onReject: () => void;
  onUndo: (actionLogId: string) => void;
}) {
  const [excludedSteps, setExcludedSteps] = useState<number[]>([]);
  const pending = state.status === "pending";
  const applied = state.status === "executed" || state.status === "undoing" || state.status === "undone";
  const revision = payload.proposalType === "operation.revise_draft" ? payload : null;
  const selectedChanges = revision?.changes.filter((_, index) => !excludedSteps.includes(index));
  const hasRevisionMetadata = Boolean(revision?.metadata && Object.values(revision.metadata).some((v) => v !== undefined));
  const title = revision ? revision.operationTitle :
    payload.proposalType === "note.update" ? payload.noteTitle ?? "Note" :
    payload.proposalType === "project.update" ? payload.projectName :
    payload.proposalType === "project.create" ? payload.name :
    payload.proposalType === "habit.create" ? payload.title :
    payload.proposalType === "habit.update" ? payload.habitTitle :
    payload.proposalType === "reminder.schedule" || payload.proposalType === "reminder.reschedule" || payload.proposalType === "reminder.cancel"
      ? payload.targetTitle ?? `${payload.targetType} reminder` : "";
  const categoryLabel = revision
    ? (revision.saveAsCopy ? "Private revision copy" : "Private operation revision")
    : payload.proposalType === "note.update" ? "Note update"
    : payload.proposalType === "project.create" ? "New project"
    : payload.proposalType === "project.update" ? "Project update"
    : payload.proposalType === "habit.create" ? "New habit"
    : payload.proposalType === "habit.update" ? "Habit update"
    : payload.proposalType === "reminder.schedule" ? "Schedule reminder"
    : payload.proposalType === "reminder.reschedule" ? "Reschedule reminder"
    : "Cancel reminder";
  return (
    <div data-testid={`proposal-card-${proposalId}`}
      className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-3 text-xs [overflow-wrap:anywhere]">
      <div className="space-y-1">
        <p className="text-[11px] font-medium text-muted-foreground">{categoryLabel}</p>
        <p className="font-semibold">{title}</p>
      </div>
      {payload.proposalType === "project.update" && payload.name !== undefined ? <p>Rename to {payload.name}</p> : null}
      {payload.proposalType === "habit.update" && payload.title !== undefined ? <p>Rename to {payload.title}</p> : null}
      {"description" in payload && (payload.description || (payload.proposalType === "project.update" || payload.proposalType === "habit.update") && payload.description !== undefined) ? (
        <p className="whitespace-pre-wrap">{payload.description || "Clear the description"}</p>
      ) : null}
      {(payload.proposalType === "habit.create" || payload.proposalType === "habit.update") && (
        <div className="space-y-1 text-muted-foreground">
          {payload.cadenceType ? <p>Cadence · {payload.cadenceType.replace("_", " ")}</p> : null}
          {payload.preferredTime ? <p>Preferred time · {payload.preferredTime}</p> : null}
          {payload.category ? <p>Category · {payload.category}</p> : null}
          {payload.linkedProjectName ? <p>Project · {payload.linkedProjectName}</p> : null}
          {payload.proposalType === "habit.update" && payload.isArchived !== undefined ? (
            <p>{payload.isArchived ? "Archive habit" : "Restore habit"}</p>
          ) : null}
        </div>
      )}
      {(payload.proposalType === "reminder.schedule" || payload.proposalType === "reminder.reschedule") && (
        <p className="mono-tabular text-muted-foreground">
          Remind at {new Date(payload.remindAtUtcMs).toLocaleString()} ({payload.timezone})
        </p>
      )}
      {payload.proposalType === "reminder.cancel" && (
        <p className="text-muted-foreground">Cancel this scheduled {payload.targetType} reminder.</p>
      )}
      {payload.proposalType === "note.update" && (
        <div className="space-y-2">
          {payload.title !== undefined ? <p>Rename to {payload.title}</p> : null}
          {payload.projectName !== undefined ? <p>Project · {payload.projectName ?? "Personal"}</p> : null}
          {payload.tags !== undefined ? <p>Tags · {payload.tags.length ? payload.tags.join(", ") : "Clear tags"}</p> : null}
          {payload.append !== undefined ? <p className="whitespace-pre-wrap">Append · {payload.append}</p> : null}
          {payload.content !== undefined ? <p className="whitespace-pre-wrap">Replace content · {payload.content || "Empty note"}</p> : null}
        </div>
      )}
      {revision?.metadata && hasRevisionMetadata ? (
        <div className="space-y-1 rounded-md border border-border bg-background p-2 text-muted-foreground">
          {revision.metadata.title ? <p className="text-foreground">Rename to {revision.metadata.title}</p> : null}
          {revision.metadata.summary ? <p>Summary · {revision.metadata.summary}</p> : null}
          {revision.metadata.domain ? <p className="capitalize">Domain · {revision.metadata.domain}</p> : null}
          {revision.metadata.difficulty ? <p className="capitalize">Difficulty · {revision.metadata.difficulty}</p> : null}
          {revision.metadata.estimatedMinutes ? <p>Estimated · {revision.metadata.estimatedMinutes} min</p> : null}
          {revision.metadata.tags ? <p>Tags · {revision.metadata.tags.join(", ") || "None"}</p> : null}
        </div>
      ) : null}
      {revision ? (
        <ol className="space-y-2">
          {revision.changes.map((change, index) => {
            if (applied && excludedSteps.includes(index)) return null;
            const kind = `${change.kind[0]?.toUpperCase()}${change.kind.slice(1)}`;
            const description = change.kind === "add" ? change.step.title :
              change.kind === "update" ? change.patch.title ?? `step ${change.stepKey}` : `step ${change.stepKey}`;
            const label = `${kind} · ${description}`;
            return (
              <li key={`${index}-${"stepKey" in change ? change.stepKey : change.step.title}`}
                className="space-y-1 rounded-md border border-border bg-background p-2">
                <AgentCheckbox
                  label={label}
                  checked={!excludedSteps.includes(index)}
                  disabled={!pending}
                  onCheckedChange={(checked) => setExcludedSteps((current) =>
                    checked ? current.filter((item) => item !== index) : [...current, index])}
                />
                {change.kind === "update" && change.patch.bodyMarkdown !== undefined
                  ? <p className="whitespace-pre-wrap pl-6">{change.patch.bodyMarkdown}</p> : null}
                {change.kind === "add" && change.step.bodyMarkdown
                  ? <p className="whitespace-pre-wrap pl-6">{change.step.bodyMarkdown}</p> : null}
                {(change.kind === "move" || change.kind === "add") &&
                  <p className="pl-6">{change.afterStepKey === null ? "At the start" :
                    change.afterStepKey ? `After step ${change.afterStepKey}` : "At the end"}</p>}
                {(change.kind === "update" || change.kind === "add") && Object.entries(
                  change.kind === "update" ? change.patch : change.step
                ).filter(([field, value]) => field !== "title" && field !== "bodyMarkdown" &&
                  value !== undefined && (change.kind === "update" || value !== null)).map(([field, value]) => (
                  <div key={field} className="whitespace-pre-wrap pl-6">
                    <span className="font-medium capitalize">{field.replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`)} · </span>
                    {value === null ? "Clear" : typeof value === "object" ? <pre className="whitespace-pre-wrap">{JSON.stringify(value, null, 2)}</pre> : String(value)}
                  </div>
                ))}
              </li>
            );
          })}
        </ol>
      ) : null}
      {revision?.secretScanFindings?.length ? (
        <ul className="space-y-1 rounded border border-reminder/40 p-2">
          {revision.secretScanFindings.map((finding) => (
            <li key={`${finding.ruleId}:${finding.field}:${finding.snippet}`}>{finding.label} · {finding.field}</li>
          ))}
        </ul>
      ) : null}
      <ProposalCardFooter
        state={state}
        approveLabel={
          revision && selectedChanges && selectedChanges.length > 0
            ? `Save selected (${selectedChanges.length}) as draft`
            : revision
              ? "Save revision as draft"
              : "Apply changes"
        }
        confirmPrompt="Apply these workspace changes?"
        disabled={Boolean(revision && !hasRevisionMetadata && selectedChanges?.length === 0)}
        onApprove={() => onApprove(revision && selectedChanges ? { ...revision, changes: selectedChanges } : payload)}
        onReject={onReject}
        onUndo={onUndo}
      />
    </div>
  );
}
