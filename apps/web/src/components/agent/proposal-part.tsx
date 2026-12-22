"use client";

import { memo } from "react";
import { toast } from "sonner";
import { AgentProposalPayloadSchema, ProposalToolOutputSchema, type AgentProposalPayload } from "@repo/contracts";
import { ExecutedActionCard } from "./cards/executed-action-card";
import { HabitCheckInCard } from "./cards/habit-check-in-card";
import { HabitRolloverDiffCard } from "./cards/habit-rollover-diff-card";
import { OperationDraftCard } from "./cards/operation-draft-card";
import { ProposalCardFooter } from "./cards/proposal-card-footer";
import { TaskAndNoteProposalCard } from "./cards/task-and-note-proposal-card";
import { WorkspaceBundleCard } from "./cards/workspace-bundle-card";
import { WorkspaceChangeCard } from "./cards/workspace-change-card";
import type { ClientProposalRuntimeState } from "./use-agent-chat";

export interface ProposalActions {
  readonly execute: (proposalId: string, payload?: AgentProposalPayload) => Promise<unknown>;
  readonly reject: (proposalId: string) => Promise<unknown>;
  readonly undo: (actionLogId: string, proposalId: string, state?: ClientProposalRuntimeState) => Promise<unknown>;
}

interface ProposalPartProps {
  readonly output: unknown;
  readonly states: Readonly<Record<string, ClientProposalRuntimeState>>;
  readonly timezone: string;
  readonly actions: ProposalActions;
}

/** Reads the proposal carried by a message part, if there is one. */
export function readProposal(output: unknown) {
  const parsed = ProposalToolOutputSchema.safeParse(output);
  return parsed.success ? parsed.data : null;
}

/**
 * A change that needs approval is the one thing in the conversation that stays a
 * card; once it is applied it settles into a quiet receipt with Undo.
 */
export const ProposalPart = memo(function ProposalPart({ output: rawOutput, states, timezone, actions }: ProposalPartProps) {
  const parsedOutput = ProposalToolOutputSchema.safeParse(rawOutput);
  if (!parsedOutput.success) {
    return null;
  }

  const { proposalId, summary, payload, execution, reviewReason, riskTier, status: initialStatus } =
    parsedOutput.data;
  const runtimeState: ClientProposalRuntimeState = states[proposalId] ?? {
    status: initialStatus,
    actionLogId: execution?.actionLogId ?? null,
    summary: execution?.summary ?? null,
    createdEntityUrl: execution?.createdEntityUrl ?? null,
    error: null,
    automatic: Boolean(execution),
  };
  const displayState: ClientProposalRuntimeState = {
    ...runtimeState,
    automatic: runtimeState.automatic ?? Boolean(execution),
    reviewReason: runtimeState.reviewReason ?? reviewReason,
    riskTier: runtimeState.riskTier ?? riskTier,
  };

  const handleUndo = (actionLogId: string) => {
    void actions.undo(actionLogId, proposalId, displayState);
  };

  // Executed actions (Auto Mode OR manually approved) render a crisp read-only
  // activity receipt instead of interactive selectable proposal controls.
  if (
    displayState.status === "executed" ||
    displayState.status === "undoing" ||
    displayState.status === "undone"
  ) {
    return (
      <ExecutedActionCard
        proposalId={proposalId}
        summary={summary}
        payload={payload}
        timezone={timezone}
        state={displayState}
        onUndo={handleUndo}
      />
    );
  }

  const handleApprove = async (editedPayload: AgentProposalPayload) => {
    const checked = AgentProposalPayloadSchema.safeParse(editedPayload);
    if (!checked.success) {
      toast.error(checked.error.issues[0]?.message ?? "Review the selected changes.");
      return;
    }
    await actions.execute(proposalId, checked.data);
  };

  const handleReject = () => {
    void actions.reject(proposalId);
  };

  if (payload.proposalType === "workspace.bundle") {
    return (
      <WorkspaceBundleCard
        payload={payload}
        state={displayState}
        onApprove={() => void handleApprove(payload)}
        onReject={handleReject}
        onUndo={handleUndo}
      />
    );
  }

  if (payload.proposalType === "habit.check_in") {
    return (
      <HabitCheckInCard
        proposalId={proposalId}
        summary={summary}
        initialPayload={payload}
        state={displayState}
        onApprove={(edited) => void handleApprove(edited)}
        onReject={handleReject}
        onUndo={handleUndo}
      />
    );
  }

  if (payload.proposalType === "habit.month_rollover") {
    return (
      <HabitRolloverDiffCard
        proposalId={proposalId}
        summary={summary}
        initialPayload={payload}
        state={displayState}
        onApprove={(edited) => void handleApprove(edited)}
        onReject={handleReject}
        onUndo={handleUndo}
      />
    );
  }

  if (payload.proposalType === "operation.create_draft") {
    return (
      <OperationDraftCard
        proposalId={proposalId}
        initialPayload={payload}
        state={displayState}
        onApprove={(edited) => void handleApprove(edited)}
        onReject={handleReject}
        onUndo={handleUndo}
      />
    );
  }

  if (
    payload.proposalType === "task.actions" ||
    payload.proposalType === "task.create" ||
    payload.proposalType === "note.create"
  ) {
    return (
      <TaskAndNoteProposalCard
        proposalId={proposalId}
        summary={summary}
        initialPayload={payload}
        timezone={timezone}
        state={displayState}
        onApprove={(edited) => void handleApprove(edited)}
        onReject={handleReject}
        onUndo={handleUndo}
      />
    );
  }

  if (
    payload.proposalType === "operation.revise_draft" ||
    payload.proposalType === "note.update" ||
    payload.proposalType === "project.create" ||
    payload.proposalType === "project.update" ||
    payload.proposalType === "habit.create" ||
    payload.proposalType === "habit.update" ||
    payload.proposalType === "reminder.schedule" ||
    payload.proposalType === "reminder.reschedule" ||
    payload.proposalType === "reminder.cancel"
  ) {
    return (
      <WorkspaceChangeCard
        proposalId={proposalId}
        payload={payload}
        state={displayState}
        onApprove={(edited) => void handleApprove(edited)}
        onReject={handleReject}
        onUndo={handleUndo}
      />
    );
  }

  return (
    <div className="space-y-2 rounded-lg border border-border bg-card p-3 text-xs">
      <p>{summary}</p>
      <ProposalCardFooter
        state={displayState}
        approveLabel="Apply change"
        confirmPrompt="Apply this workspace change?"
        onApprove={() => void handleApprove(payload)}
        onReject={handleReject}
        onUndo={handleUndo}
      />
    </div>
  );
});
