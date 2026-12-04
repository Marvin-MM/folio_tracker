"use client";

import { useState } from "react";
import type { AgentProposalPayload } from "@repo/contracts";
import { AgentCheckbox } from "@/components/ui-agent";
import type { ClientProposalRuntimeState } from "../use-agent-chat";
import { ProposalCardFooter } from "./proposal-card-footer";

type Payload = Extract<AgentProposalPayload, {
  proposalType: "operation.revise_draft" | "note.update" | "project.create" | "project.update";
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
  const title = revision ? revision.operationTitle :
    payload.proposalType === "note.update" ? payload.noteTitle ?? "Note" :
    payload.proposalType === "project.update" ? payload.projectName :
    payload.proposalType === "project.create" ? payload.name : "";
  return (
    <div data-testid={`proposal-card-${proposalId}`}
      className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-3 text-xs [overflow-wrap:anywhere]">
      <div className="space-y-1">
        <p className="text-[11px] font-medium text-muted-foreground">
          {revision ? revision.saveAsCopy ? "Private revision copy" : "Private operation revision" :
            payload.proposalType === "note.update" ? "Note update" :
            payload.proposalType === "project.create" ? "New project" : "Project update"}
        </p>
        <p className="font-semibold">{title}</p>
      </div>
      {payload.proposalType === "project.update" && payload.name !== undefined ? <p>Rename to {payload.name}</p> : null}
      {"description" in payload && (payload.description || payload.proposalType === "project.update" && payload.description !== undefined) ? (
        <p className="whitespace-pre-wrap">{payload.description || "Clear the description"}</p>
      ) : null}
      {payload.proposalType === "note.update" && (
        <div className="space-y-2">
          {payload.title !== undefined ? <p>Rename to {payload.title}</p> : null}
          {payload.append !== undefined ? <p className="whitespace-pre-wrap">Append · {payload.append}</p> : null}
          {payload.content !== undefined ? <p className="whitespace-pre-wrap">Replace content · {payload.content || "Empty note"}</p> : null}
        </div>
      )}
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
        approveLabel={selectedChanges ? `Save selected (${selectedChanges.length}) as draft` : "Apply changes"}
        confirmPrompt="Apply these workspace changes?"
        disabled={selectedChanges?.length === 0}
        onApprove={() => onApprove(revision && selectedChanges ? { ...revision, changes: selectedChanges } : payload)}
        onReject={onReject}
        onUndo={onUndo}
      />
    </div>
  );
}
