import type { WorkspaceBundleChange, WorkspaceBundleInput, WorkspaceBundleProposal } from "@repo/contracts";
import type { EntityToIndex, WorkspaceExecutionResult, WorkspaceUndoResult } from "../../../application/ports/outbound/workspace-gateway-port";
import { AgentValidationError } from "../../../domain/errors/agent-errors";
import { materializeBundleChange, validateWorkspaceBundle } from "../../../domain/policies/workspace-bundle-policy";
import { resolveRequestedTaskTitle } from "../../../domain/policies/auto-approval-policy";
import type { WorkspaceAcidAdapter } from "./workspace-acid-adapter";

export async function prepareWorkspaceBundle(
  workspace: WorkspaceAcidAdapter,
  userId: string,
  timezone: string,
  text: string,
  changes: WorkspaceBundleInput["changes"],
  readSharedContent: () => void,
): Promise<WorkspaceBundleProposal> {
  validateWorkspaceBundle(changes);
  const planned = new Map<string, WorkspaceBundleChange>();
  const checkProject = async (projectId?: string | null) => {
    if (!projectId) return null;
    const project = await workspace.assertCanWriteProject(userId, projectId);
    if (project.hasOtherMembers) readSharedContent();
    return project;
  };
  const checkTimes = (change: { remindAtUtcMs?: number | null }) => {
    if (change.remindAtUtcMs != null && change.remindAtUtcMs <= Date.now()) {
      throw new AgentValidationError("Reminder time must be in the future.");
    }
  };
  const prepare = async (change: WorkspaceBundleInput["changes"][number]): Promise<WorkspaceBundleChange> => {
    switch (change.kind) {
      case "project.create": return change;
      case "project.update": {
        const project = await workspace.getOwnedProject(userId, change.projectId);
        await checkProject(project.id);
        if (change.name === undefined && change.description === undefined) {
          throw new AgentValidationError("Specify what should change in the project.");
        }
        return { ...change, projectName: project.name, expectedUpdatedAt: project.updatedAt };
      }
      case "task.create": {
        checkTimes(change);
        const project = await checkProject(change.projectId);
        const parent = change.projectRef ? planned.get(change.projectRef) : undefined;
        const assigneeId = change.assigneeId === "self" ? userId : change.assigneeId;
        let assigneeName: string | undefined;
        if (assigneeId) {
          if (project) {
            assigneeName = (await workspace.getAssignableMember(userId, project.id, assigneeId)).name;
          } else if (parent?.kind !== "project.create" || assigneeId !== userId) {
            throw new AgentValidationError("Only the owner can be assigned a task in a new project. Assign other people after they join.");
          }
        }
        return {
          ...change, assigneeId, assigneeName,
          title: resolveRequestedTaskTitle(text, change.title),
          projectName: parent?.kind === "project.create" ? parent.name : project?.name,
        };
      }
      case "task.update": {
        checkTimes(change);
        if (Object.entries(change).every(([key, value]) => ["id", "kind", "taskId"].includes(key) || value === undefined)) {
          throw new AgentValidationError("Specify what should change in the task.");
        }
        const task = await workspace.getTaskForProposal(userId, change.taskId);
        const project = await checkProject(task.projectId);
        const assigneeId = change.assigneeId === "self" ? userId : change.assigneeId;
        if (assigneeId && !project) throw new AgentValidationError("Choose a project before assigning a task.");
        const assignee = assigneeId && project
          ? await workspace.getAssignableMember(userId, project.id, assigneeId) : null;
        return {
          ...change, assigneeId, taskTitle: task.title, projectId: task.projectId,
          expectedUpdatedAt: task.updatedAt, assigneeName: assignee?.name,
        };
      }
      case "note.create": {
        checkTimes(change);
        const project = await checkProject(change.projectId);
        const parent = change.projectRef ? planned.get(change.projectRef) : undefined;
        return { ...change, projectName: parent?.kind === "project.create" ? parent.name : project?.name };
      }
      case "note.update": {
        if (change.append !== undefined && change.content !== undefined ||
          change.title === undefined && change.append === undefined && change.content === undefined) {
          throw new AgentValidationError("Specify a note edit and choose whether to append or replace its content.");
        }
        const note = await workspace.getWritableNote(userId, change.noteId);
        await checkProject(note.projectId);
        return { ...change, noteTitle: note.title, expectedUpdatedAt: note.updatedAt };
      }
      case "reminder.schedule": {
        checkTimes(change);
        if (change.targetRef) {
          const target = planned.get(change.targetRef);
          if (target?.kind === "task.create" || target?.kind === "note.create") return { ...change, targetTitle: target.title };
        }
        if (change.targetId) {
          const target = change.targetType === "task"
            ? await workspace.getTaskForProposal(userId, change.targetId)
            : await workspace.getWritableNote(userId, change.targetId);
          await checkProject(target.projectId);
          return { ...change, targetTitle: target.title };
        }
        throw new AgentValidationError("Choose the reminder's task or note.");
      }
    }
  };
  for (const change of changes) planned.set(change.id, await prepare(change));
  return { proposalType: "workspace.bundle", timezone, changes: [...planned.values()] };
}

type BundleActionSnapshot = {
  actionType: string;
  id: string;
  targetRef?: string;
  beforeSnapshot: Record<string, unknown>;
  afterSnapshot: Record<string, unknown>;
};

function createdId(change: WorkspaceBundleChange, result: WorkspaceExecutionResult): string | undefined {
  if (change.kind === "project.create") return result.afterSnapshot.projectId as string;
  if (change.kind === "note.create") return result.afterSnapshot.createdNoteId as string;
  if (change.kind === "task.create") return (result.afterSnapshot.createdTaskIds as string[] | undefined)?.[0];
}

export async function executeWorkspaceBundle(
  workspace: WorkspaceAcidAdapter,
  userId: string,
  payload: WorkspaceBundleProposal,
  automaticallyApply: boolean | undefined,
): Promise<WorkspaceExecutionResult> {
  validateWorkspaceBundle(payload.changes);
  const ids = new Map<string, string>();
  const resolveRef = (ref: string) => {
    const id = ids.get(ref);
    if (!id) throw new AgentValidationError("A required item could not be created.");
    return id;
  };
  const actions: BundleActionSnapshot[] = [];
  const affectedDomains = new Set<WorkspaceExecutionResult["affectedDomains"][number]>();
  const indexItems: EntityToIndex[] = [];
  let createdEntityUrl: string | undefined;

  for (const change of payload.changes) {
    const mutation = materializeBundleChange(change, payload.timezone, resolveRef);
    const result = await workspace.executeProposal({ userId, timezone: payload.timezone, payload: mutation, automaticallyApply });
    const id = createdId(change, result);
    if (id) ids.set(change.id, id);
    for (const domain of result.affectedDomains) affectedDomains.add(domain);
    indexItems.push(...result.indexItems);
    createdEntityUrl ??= result.createdEntityUrl;
    actions.push({
      actionType: mutation.proposalType, id: change.id,
      targetRef: change.kind === "reminder.schedule" ? change.targetRef : undefined,
      beforeSnapshot: result.beforeSnapshot, afterSnapshot: result.afterSnapshot,
    });
  }

  return {
    summary: `Applied ${actions.length} workspace ${actions.length === 1 ? "change" : "changes"}.`,
    affectedDomains: [...affectedDomains],
    beforeSnapshot: {},
    afterSnapshot: { actions },
    createdEntityUrl,
    indexItems,
  };
}

export async function undoWorkspaceBundle(
  workspace: WorkspaceAcidAdapter,
  userId: string,
  timezone: string,
  afterSnapshot: Record<string, unknown>,
): Promise<WorkspaceUndoResult> {
  const actions = afterSnapshot.actions as BundleActionSnapshot[] | undefined;
  if (!actions?.length) throw new AgentValidationError("This plan has no saved changes to undo.");
  const affectedDomains = new Set<WorkspaceUndoResult["affectedDomains"][number]>();
  const indexItems: EntityToIndex[] = [];
  const deletedIndexItems: Pick<EntityToIndex, "entityType" | "entityId">[] = [];
  const cancelledReminders = new Map<string, string[]>();
  for (const action of [...actions].reverse()) {
    const related = cancelledReminders.get(action.id);
    const result = await workspace.undoAction({
      userId, timezone, actionType: action.actionType,
      beforeSnapshot: action.beforeSnapshot,
      afterSnapshot: related ? {
        ...action.afterSnapshot,
        createdReminderIds: [...((action.afterSnapshot.createdReminderIds as string[] | undefined) ?? []), ...related],
      } : action.afterSnapshot,
    });
    if (action.targetRef) {
      const reminders = (action.afterSnapshot.createdReminderIds as string[] | undefined) ?? [];
      cancelledReminders.set(action.targetRef, [...(cancelledReminders.get(action.targetRef) ?? []), ...reminders]);
    }
    for (const domain of result.affectedDomains) affectedDomains.add(domain);
    indexItems.push(...(result.indexItems ?? []));
    deletedIndexItems.push(...(result.deletedIndexItems ?? []));
  }
  return { summary: "Undid the workspace plan.", affectedDomains: [...affectedDomains], indexItems, deletedIndexItems };
}
