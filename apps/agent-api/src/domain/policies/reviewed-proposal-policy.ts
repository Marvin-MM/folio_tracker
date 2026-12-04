import type { AgentProposalPayload, TaskActionItem } from "@repo/contracts";

function serialize(value: unknown) {
  return JSON.stringify(value, (_key, child: unknown) => {
    if (!child || typeof child !== "object" || Array.isArray(child)) return child;
    return Object.fromEntries(Object.keys(child).sort().map((key) => [key, (child as Record<string, unknown>)[key]]));
  });
}

function equal(left: unknown, right: unknown): boolean {
  return serialize(left) === serialize(right);
}

function isTaskSelection(original: TaskActionItem, selection: TaskActionItem): boolean {
  if (selection.selected && selection.includeTask === false &&
    (selection.kind !== "create" || !selection.note || selection.assigneeId !== undefined ||
      selection.assigneeName !== undefined || selection.dueAtUtcMs !== undefined || selection.remindAtUtcMs !== undefined)) return false;
  if (selection.selected && selection.kind === "reschedule" && selection.dueAtUtcMs === undefined) return false;
  if (selection.selected && selection.kind === "attach_reminder" && selection.remindAtUtcMs == null) return false;
  return equal({
    ...original,
    selected: selection.selected,
    includeTask: selection.includeTask,
    assigneeId: selection.assigneeId === undefined ? undefined : original.assigneeId,
    assigneeName: selection.assigneeName === undefined ? undefined : original.assigneeName,
    dueAtUtcMs: selection.dueAtUtcMs === undefined ? undefined : original.dueAtUtcMs,
    remindAtUtcMs: selection.remindAtUtcMs === undefined ? undefined : original.remindAtUtcMs,
    note: selection.note && original.note && {
      ...original.note,
      remindAtUtcMs: selection.note.remindAtUtcMs === undefined ? undefined : original.note.remindAtUtcMs,
    },
  }, selection);
}

export function isAllowedProposalReview(original: AgentProposalPayload, reviewed: AgentProposalPayload): boolean {
  if (original.proposalType !== reviewed.proposalType) return false;

  if (original.proposalType === "task.actions" && reviewed.proposalType === "task.actions") {
    let cursor = 0;
    return original.timezone === reviewed.timezone && reviewed.actions.every((selection) => {
      const index = original.actions.findIndex((action, i) => i >= cursor && action.id === selection.id);
      if (index === -1) return false;
      cursor = index + 1;
      return isTaskSelection(original.actions[index]!, selection);
    });
  }

  if (equal(original, reviewed)) return true;

  if (original.proposalType === "habit.check_in" && reviewed.proposalType === "habit.check_in") {
    const habits = new Map(original.entries.map((entry) => [entry.habitId, entry]));
    return original.dateKey === reviewed.dateKey && original.timezone === reviewed.timezone &&
      reviewed.entries.every((entry) => {
        const initial = habits.get(entry.habitId);
        return initial && equal({ ...initial, status: entry.status, note: entry.note }, entry);
      });
  }

  if (original.proposalType === "habit.month_rollover" && reviewed.proposalType === "habit.month_rollover") {
    const add = original.add.map((item, index) => ({
      ...item,
      cadence: reviewed.add[index]?.cadence ?? item.cadence,
    }));
    return equal({ ...original, add }, reviewed);
  }

  if (original.proposalType === "operation.revise_draft" && reviewed.proposalType === "operation.revise_draft") {
    const { changes, ...target } = reviewed;
    const { changes: originalChanges, ...originalTarget } = original;
    if (!equal(target, originalTarget)) return false;
    let cursor = 0;
    return changes.every((change) => {
      const index = originalChanges.findIndex((candidate, i) => i >= cursor && equal(candidate, change));
      if (index === -1) return false;
      cursor = index + 1;
      return true;
    });
  }

  return false;
}
