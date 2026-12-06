import type { AffectedEntityRef, WorkspaceBundleChange, WorkspaceBundleInput, WorkspaceBundleProposal } from "@repo/contracts";
import {
  scanOperationForSecrets,
  type OperationPrerequisite,
  type OperationStep,
  type OperationVariable,
} from "@repo/core/domain/operations";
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
): Promise<{ payload: WorkspaceBundleProposal; hasSecretBlockers: boolean }> {
  validateWorkspaceBundle(changes);
  const planned = new Map<string, WorkspaceBundleChange>();
  let hasSecretBlockers = false;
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
        await checkProject(task.projectId);
        const parent = change.projectRef ? planned.get(change.projectRef) : undefined;
        const targetProjectId = change.projectRef
          ? undefined
          : change.projectId !== undefined
            ? change.projectId
            : task.projectId;
        const targetProject = await checkProject(targetProjectId);
        const assigneeId = change.assigneeId === "self" ? userId : change.assigneeId;
        let assigneeName: string | undefined;
        if (assigneeId) {
          if (targetProject) {
            assigneeName = (await workspace.getAssignableMember(userId, targetProject.id, assigneeId)).name;
          } else if (parent?.kind !== "project.create" || assigneeId !== userId) {
            throw new AgentValidationError("Choose a project before assigning a task.");
          }
        }
        return {
          ...change,
          assigneeId,
          taskTitle: task.title,
          projectId: change.projectRef ? undefined : (change.projectId !== undefined ? change.projectId : task.projectId),
          projectName: parent?.kind === "project.create" ? parent.name : targetProject?.name,
          expectedUpdatedAt: task.updatedAt,
          assigneeName,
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
          change.title === undefined && change.append === undefined && change.content === undefined &&
          change.tags === undefined && change.projectId === undefined && change.projectRef === undefined) {
          throw new AgentValidationError("Specify a note edit and choose whether to append or replace its content.");
        }
        const note = await workspace.getWritableNote(userId, change.noteId);
        await checkProject(note.projectId);
        const targetProject = change.projectId ? await checkProject(change.projectId) : null;
        const parent = change.projectRef ? planned.get(change.projectRef) : undefined;
        return {
          ...change,
          noteTitle: note.title,
          expectedUpdatedAt: note.updatedAt,
          projectName: parent?.kind === "project.create" ? parent.name : targetProject?.name,
        };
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
      case "reminder.reschedule": {
        checkTimes(change);
        const { reminder, targetType, targetTitle } = await workspace.getOwnedReminder(userId, change.reminderId);
        return {
          ...change,
          expectedVersion: reminder.version,
          targetType,
          targetTitle,
        };
      }
      case "reminder.cancel": {
        const { reminder, targetType, targetTitle } = await workspace.getOwnedReminder(userId, change.reminderId);
        return {
          ...change,
          expectedVersion: reminder.version,
          targetType,
          targetTitle,
          previousRemindAtUtcMs: reminder.remindAt,
        };
      }
      case "habit.create": {
        const linkedProject = await checkProject(change.linkedProjectId);
        const parent = change.linkedProjectRef ? planned.get(change.linkedProjectRef) : undefined;
        return {
          ...change,
          linkedProjectName: parent?.kind === "project.create" ? parent.name : linkedProject?.name ?? null,
        };
      }
      case "habit.update": {
        const habit = await workspace.getOwnedHabit(userId, change.habitId);
        const linkedProject = change.linkedProjectId ? await checkProject(change.linkedProjectId) : null;
        const parent = change.linkedProjectRef ? planned.get(change.linkedProjectRef) : undefined;
        if (Object.entries(change).every(([key, value]) => ["id", "kind", "habitId"].includes(key) || value === undefined)) {
          throw new AgentValidationError("Specify what should change in the habit.");
        }
        return {
          ...change,
          habitTitle: habit.title,
          expectedUpdatedAt: habit.updatedAt,
          linkedProjectName: parent?.kind === "project.create" ? parent.name : linkedProject?.name ?? null,
        };
      }
      case "habit.check_in": {
        const verifiedEntries = await Promise.all(change.entries.map(async (entry) => {
          if (entry.habitRef) {
            const parent = planned.get(entry.habitRef);
            if (parent?.kind !== "habit.create") {
              throw new AgentValidationError("Habit check-in habitRef must point to an earlier habit.create.");
            }
            return { ...entry, habitTitle: parent.title };
          }
          const habit = await workspace.getOwnedHabit(userId, entry.habitId!);
          return { ...entry, habitId: habit.id, habitTitle: habit.title };
        }));
        return { ...change, entries: verifiedEntries };
      }
      case "operation.create_draft": {
        const rawVariables = change.variables ?? [];
        const rawPrereqs = change.prerequisites ?? [];
        const rawTags = change.tags ?? [];
        const rawCitations = change.citations ?? [];
        const sanitizedVariables = rawVariables.map((v) => ({
          ...v,
          defaultValue: v.type === "secret" ? null : v.defaultValue ?? null,
        }));
        const scanVars: OperationVariable[] = sanitizedVariables.map((v) => ({
          key: v.key,
          label: v.label,
          type: v.type,
          required: v.required,
          ...(v.type !== "secret" && v.defaultValue ? { defaultValue: v.defaultValue } : {}),
          ...(v.type === "select" && v.options?.length ? { options: v.options } : {}),
        }));
        const scanPrereqs: OperationPrerequisite[] = rawPrereqs.map((p, idx) => ({
          id: `prereq_${idx + 1}`,
          label: p.label,
          ...(p.detail ? { detail: p.detail } : {}),
        }));
        const scanSteps: OperationStep[] = change.steps.map((s, idx) => ({
          key: `step_${idx + 1}`,
          position: `a${String(idx).padStart(4, "0")}`,
          type: s.type ?? "action",
          title: s.title,
          bodyMarkdown: s.bodyMarkdown ?? "",
          codeBlock: s.codeBlock ?? null,
          timerSeconds: s.timerSeconds ?? null,
          verificationCue: s.verificationCue ?? null,
          rollbackHint: s.rollbackHint ?? null,
          branchHint: s.branchHint ?? null,
        }));
        const report = scanOperationForSecrets({
          title: change.title,
          summary: change.summary,
          variables: scanVars,
          prerequisites: scanPrereqs,
          steps: scanSteps,
        });
        if (report.blockers.length > 0) hasSecretBlockers = true;
        return {
          ...change,
          tags: rawTags,
          prerequisites: rawPrereqs,
          citations: rawCitations,
          variables: sanitizedVariables,
          visibility: "private",
          secretScanFindings: report.findings.slice(0, 50).map((f) => ({
            field: f.location,
            ruleId: f.ruleId,
            label: f.ruleLabel,
            snippet: f.redactedMatch,
          })),
        };
      }
      case "operation.revise_draft": {
        const detail = await workspace.operationService.getOperationDetail(userId, change.operationId);
        const operation = detail.operation;
        if (operation.ownerId !== userId || operation.isArchived) {
          throw new AgentValidationError("Choose an active operation you own.");
        }
        const meta = change.metadata;
        const hasMeta = Boolean(meta && Object.values(meta).some((value) => value !== undefined));
        if (!hasMeta && change.changes.length === 0) {
          throw new AgentValidationError("Specify at least one metadata edit or step change for this Operation.");
        }
        const steps = change.changes.length > 0
          ? workspace.buildOperationRevisionSteps(detail.currentVersion.steps, change.changes)
          : detail.currentVersion.steps;
        const scan = scanOperationForSecrets({
          title: meta?.title ?? operation.title,
          summary: meta?.summary ?? operation.summary,
          steps,
          variables: detail.currentVersion.variables,
          prerequisites: detail.currentVersion.prerequisites,
        });
        if (scan.blockers.length > 0) {
          throw new AgentValidationError("Remove hardcoded secrets from the revision before saving it.");
        }
        return {
          ...change,
          operationTitle: operation.title,
          expectedEditVersion: operation.editVersion,
          saveAsCopy: !(await workspace.canReviseOperationInPlace(userId, operation)),
          secretScanFindings: scan.findings.slice(0, 50).map((finding) => ({
            field: finding.location,
            ruleId: finding.ruleId,
            label: finding.ruleLabel,
            snippet: finding.redactedMatch,
          })),
        };
      }
    }
  };
  for (const change of changes) planned.set(change.id, await prepare(change));
  return {
    payload: { proposalType: "workspace.bundle", timezone, changes: [...planned.values()] },
    hasSecretBlockers,
  };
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
  if (change.kind === "habit.create") return result.afterSnapshot.createdHabitId as string;
  if (change.kind === "operation.create_draft") return result.afterSnapshot.createdOperationId as string;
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
  const affectedEntities: AffectedEntityRef[] = [];
  const indexItems: EntityToIndex[] = [];
  let createdEntityUrl: string | undefined;

  for (const change of payload.changes) {
    const mutation = materializeBundleChange(change, payload.timezone, resolveRef);
    const result = await workspace.executeProposal({ userId, timezone: payload.timezone, payload: mutation, automaticallyApply });
    const id = createdId(change, result);
    if (id) ids.set(change.id, id);
    for (const domain of result.affectedDomains) affectedDomains.add(domain);
    if (result.affectedEntities?.length) affectedEntities.push(...result.affectedEntities);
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
    affectedEntities,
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
