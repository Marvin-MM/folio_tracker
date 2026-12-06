import type { AgentProposalPayload, WorkspaceBundleChange, WorkspaceBundleInput } from "@repo/contracts";
import { AgentValidationError } from "../errors/agent-errors";
import { getTaskRequestRequirements, getWorkspaceBundleRequirements } from "./prompt-policy";

type BundleInputChange = WorkspaceBundleInput["changes"][number];

export function explicitBundleLocalTime(text: string, today: string) {
  const unquoted = text.replace(/"[^"\n]*"|“[^”\n]*”|(?<!\p{L})'[^'\n]+'(?!\p{L})/gu, " ");
  const clocks = [...unquoted.matchAll(/\b(\d{1,2})(?::([0-5]\d))?\s*([ap])\.?m\.?\b|\b([01]?\d|2[0-3]):([0-5]\d)\b/gi)];
  const dates = [...unquoted.matchAll(/\b(?:today|tonight|tomorrow|\d{4}-\d{2}-\d{2})\b/gi)];
  if (clocks.length !== 1 || dates.length !== 1 || /\b(?:noon|midnight|later|next week|monday|tuesday|wednesday|thursday|friday|saturday|sunday|in \d+ (?:minutes?|hours?|days?))\b/i.test(unquoted)) return null;
  const [first, second] = [clocks[0]!, dates[0]!].sort((left, right) => left.index - right.index);
  if (!first || !second || !/^\s*(?:at|on|by)?\s*$/i.test(unquoted.slice(first.index + first[0].length, second.index))) return null;
  const [, h12, m12, suffix, h24, m24] = clocks[0]!;
  if (h12 && (Number(h12) < 1 || Number(h12) > 12)) return null;
  const hourly = h12 ? Number(h12) % 12 + (suffix?.toLowerCase() === "p" ? 12 : 0) : Number(h24);
  const dateWord = dates[0]![0].toLowerCase();
  const date = dateWord === "tomorrow" ? new Date(Date.parse(today + "T00:00:00Z") + 86_400_000).toISOString().slice(0, 10)
    : dateWord === "today" || dateWord === "tonight" ? today : dateWord;
  return { date, time: String(hourly).padStart(2, "0") + ":" + (m12 ?? m24 ?? "00") };
}

export function completeExplicitBundleFields(
  text: string,
  proposed: readonly BundleInputChange[],
  resolvedTimes: ReadonlySet<number>,
): BundleInputChange[] {
  const requirements = getWorkspaceBundleRequirements(text);
  const { self, noteReminder, taskReminder } = getTaskRequestRequirements(text);
  const changes = [...proposed];
  const ids = new Set(changes.map(({ id }) => id));
  const nextId = (kind: string) => {
    let suffix = 1;
    while (ids.has(`requested-${kind}-${suffix}`)) suffix++;
    const id = `requested-${kind}-${suffix}`;
    ids.add(id);
    return id;
  };
  const getNamedCreate = (kind: string, maxLength: number) => {
    const pattern = new RegExp(`\\b(?:create|add|make|start|build|set up|and)\\s+(?:(?:a|an|the|new|another|one)\\s+){0,4}${kind}\\s+(?:named|called|titled)\\s*(?:"([^"]+)"|“([^”]+)”|'([^']+)')`, "gi");
    const matches = [...text.matchAll(pattern)];
    const name = matches.length === 1 ? matches[0]?.slice(1).find(Boolean)?.trim() : undefined;
    return name && name.length <= maxLength ? name : undefined;
  };
  const projectName = requirements.projectCreate && requirements.projects <= 1 ? getNamedCreate("project", 120) : undefined;
  const taskTitle = requirements.task && requirements.tasks <= 1 ? getNamedCreate("task", 300) : undefined;
  const noteTitle = requirements.note && requirements.notes <= 1 ? getNamedCreate("note", 300) : undefined;
  if (projectName && !changes.some(({ kind }) => kind === "project.create")) {
    changes.unshift({ id: nextId("project"), kind: "project.create", name: projectName });
  }
  if (taskTitle && !changes.some(({ kind }) => kind === "task.create" || kind === "task.update")) {
    changes.push({ id: nextId("task"), kind: "task.create", title: taskTitle });
  }
  if (noteTitle && !changes.some(({ kind }) => kind === "note.create" || kind === "note.update")) {
    changes.push({ id: nextId("note"), kind: "note.create", title: noteTitle, content: "", tags: [] });
  }
  const projects = changes.filter((change) => change.kind === "project.create");
  const tasks = changes.filter((change): change is Extract<BundleInputChange, { kind: "task.create" | "task.update" }> =>
    change.kind === "task.create" || change.kind === "task.update");
  const notes = changes.filter((change) => change.kind === "note.create");
  const hasSeparateScope = /\b(?:personal|inbox|separate|unrelated|not related|outside|independent|standalone|general|(?:existing|other|another) project)\b/i.test(text);
  const alreadyHasExplicitLinks = changes.some(
    (change) => (change.kind === "task.create" || change.kind === "note.create") && Boolean(change.projectRef),
  );
  const newProjectRef =
    requirements.relatedToNewProject && projects.length === 1 && !hasSeparateScope && !alreadyHasExplicitLinks
      ? projects[0]!.id
      : undefined;
  const quotedNoteText = text.match(/\bnote\b[^.!?\n]{0,180}?\b(?:with (?:the )?(?:exact )?(?:text|content)|should (?:say|read)|saying|reading|containing)\s*[:=]?\s*(?:"([^"]+)"|“([^”]+)”|'([^']+)')/i);
  const noteText = notes.length === 1 ? quotedNoteText?.slice(1).find(Boolean) : undefined;
  const [onlyTime] = resolvedTimes;
  if (requirements.reminder && resolvedTimes.size === 1 && onlyTime &&
    !changes.some((change) => "remindAtUtcMs" in change && change.remindAtUtcMs != null)) {
    if (noteReminder && !taskReminder && notes.length === 1) {
      changes.push({ id: nextId("reminder"), kind: "reminder.schedule", targetType: "note", targetRef: notes[0]!.id, remindAtUtcMs: onlyTime });
    } else if (taskReminder && !noteReminder && tasks.length === 1 && tasks[0]!.kind === "task.create") {
      changes.push({ id: nextId("reminder"), kind: "reminder.schedule", targetType: "task", targetRef: tasks[0]!.id, remindAtUtcMs: onlyTime });
    }
  }
  if (changes.length > 24) throw new AgentValidationError("A workspace plan can contain up to 24 changes.");
  return changes.map((change) => {
    switch (change.kind) {
      case "project.create":
        return projectName && projects.length === 1 ? { ...change, name: projectName } : change;
      case "task.create":
        return { ...change, projectRef: change.projectRef ?? (change.projectId !== undefined ? undefined : newProjectRef),
          title: tasks.length === 1 ? taskTitle ?? change.title : change.title,
          assigneeId: change.assigneeId === undefined && self && tasks.length === 1 ? "self" : change.assigneeId };
      case "task.update":
        return { ...change, assigneeId: change.assigneeId === undefined && self && tasks.length === 1 ? "self" : change.assigneeId };
      case "note.create":
        return { ...change, projectRef: change.projectRef ?? (change.projectId !== undefined ? undefined : newProjectRef),
          title: notes.length === 1 ? noteTitle ?? change.title : change.title,
          content: noteText ?? change.content };
      case "reminder.schedule": {
        if (change.targetId || change.targetRef) return change;
        const candidates = change.targetType === "note" ? notes : tasks.filter((task) => task.kind === "task.create");
        const explicitTarget = change.targetType === "note"
          ? noteReminder || /\bremind me\b[^.!?\n]{0,55}\b(?:the|that|this) note\b/i.test(text)
          : taskReminder || /\bremind me\b[^.!?\n]{0,55}\b(?:the|that|this) task\b/i.test(text);
        return explicitTarget && candidates.length === 1 ? { ...change, targetRef: candidates[0]!.id } : change;
      }
      default: return change;
    }
  });
}

export function validateWorkspaceBundle(changes: readonly BundleInputChange[]) {
  const seen = new Map<string, BundleInputChange["kind"]>();
  const updated = new Set<string>();
  for (const change of changes) {
    if (seen.has(change.id)) throw new AgentValidationError("Each change needs a distinct ID.");
    if (change.kind === "task.create" || change.kind === "task.update" || change.kind === "note.create" || change.kind === "note.update") {
      if (change.projectRef && (change.projectId || seen.get(change.projectRef) !== "project.create")) {
        throw new AgentValidationError("Link the item to an existing project or to one earlier project in the plan.");
      }
    }
    if (change.kind === "habit.create" || change.kind === "habit.update") {
      if (change.linkedProjectRef && (change.linkedProjectId || seen.get(change.linkedProjectRef) !== "project.create")) {
        throw new AgentValidationError("Link the habit to an existing project or to one earlier project in the plan.");
      }
    }
    if (change.kind === "habit.check_in") {
      for (const entry of change.entries) {
        if (Boolean(entry.habitId) === Boolean(entry.habitRef) ||
          entry.habitRef && seen.get(entry.habitRef) !== "habit.create") {
          throw new AgentValidationError("Each habit check-in entry must target an existing habit or an earlier habit.create in the plan.");
        }
      }
    }
    if (change.kind === "reminder.schedule") {
      if (Boolean(change.targetId) === Boolean(change.targetRef) ||
        change.targetRef && seen.get(change.targetRef) !== `${change.targetType}.create`) {
        throw new AgentValidationError("Target an existing item or an earlier task or note in the plan.");
      }
    }

    const existing = change.kind === "project.update" ? change.projectId
      : change.kind === "task.update" ? change.taskId
      : change.kind === "note.update" ? change.noteId
      : change.kind === "habit.update" ? change.habitId
      : change.kind === "reminder.reschedule" || change.kind === "reminder.cancel" ? change.reminderId
      : change.kind === "operation.revise_draft" ? change.operationId : undefined;
    if (existing) {
      const key = `${change.kind}:${existing}`;
      if (updated.has(key)) throw new AgentValidationError("Combine edits to the same item into a single change.");
      updated.add(key);
    }
    seen.set(change.id, change.kind);
  }
}

export function validateWorkspaceBundleScope(text: string, changes: readonly BundleInputChange[]) {
  const requirements = getWorkspaceBundleRequirements(text);
  const taskRequirements = getTaskRequestRequirements(text);
  const projects = changes.filter(({ kind }) => kind === "project.create");
  const tasks = changes.filter((change): change is Extract<BundleInputChange, { kind: "task.create" | "task.update" }> =>
    change.kind === "task.create" || change.kind === "task.update");
  const notes = changes.filter(({ kind }) => kind === "note.create" || kind === "note.update");
  const reminders = changes.filter((change) =>
    ("remindAtUtcMs" in change && change.remindAtUtcMs != null) ||
    change.kind === "reminder.cancel" ||
    change.kind === "reminder.reschedule"
  );
  const habits = changes.filter(({ kind }) =>
    kind === "habit.create" || kind === "habit.update" || kind === "habit.check_in"
  );
  const ops = changes.filter(({ kind }) =>
    kind === "operation.create_draft" || kind === "operation.revise_draft"
  );
  const missing = [
    projects.length < Math.max(requirements.projects, Number(requirements.projectCreate)) && "new project",
    changes.filter(({ kind }) => kind === "project.update").length <
      Math.max(requirements.projectEdits, Number(requirements.projectUpdate)) && "project edit",
    tasks.length < Math.max(requirements.tasks, Number(requirements.task)) && "task",
    notes.length < Math.max(requirements.notes, Number(requirements.note)) && "note",
    requirements.habit && !habits.length && "habit",
    requirements.operation && !ops.length && "operation",
    requirements.reminder && !reminders.length && "reminder",
    taskRequirements.assign && !tasks.some((task) => task.assigneeId) && "assignee",
    taskRequirements.due && !tasks.some((task) => task.dueAtUtcMs != null) && "task due date",
    taskRequirements.noteReminder && !reminders.some((change) => change.kind === "note.create" ||
      change.kind === "reminder.schedule" && change.targetType === "note") && "note reminder",
    taskRequirements.taskReminder && !reminders.some((change) => change.kind === "task.create" || change.kind === "task.update" ||
      change.kind === "reminder.schedule" && change.targetType === "task") && "task reminder",
  ].filter(Boolean);
  if (missing.length) throw new AgentValidationError(`Include all requested changes in the plan: ${missing.join(", ")}.`);
  if (requirements.relatedToNewProject) {
    const createdItems = changes.filter((change) =>
      change.kind === "task.create" || change.kind === "note.create" || change.kind === "habit.create"
    );
    const hasSeparateScope = /\b(?:personal|inbox|separate|unrelated|not related|outside|independent|standalone|general|(?:existing|other|another) project)\b/i.test(text);
    const hasLink = createdItems.some((change) =>
      change.kind === "habit.create" ? Boolean(change.linkedProjectRef) : Boolean(change.projectRef)
    );
    const mislinkedToOtherProject = !hasSeparateScope && projects.length === 1 && createdItems.some((change) =>
      change.kind === "habit.create" ? Boolean(change.linkedProjectId) : Boolean(change.projectId)
    );
    if (createdItems.length > 0 && (!hasLink || mislinkedToOtherProject)) {
      throw new AgentValidationError("Use projectRef to link the items belonging to the new project (unrelated standalone items can omit projectRef).");
    }
  }
}

export function bundleTimesMatchRequest(
  text: string,
  changes: readonly WorkspaceBundleChange[],
  getLocalTime: (timestamp: number) => { dateKey: string; localTime: string },
  now = Date.now(),
): boolean {
  const explicitDates = [...text.matchAll(/\b\d{4}-\d{2}-\d{2}\b/g)].map(([date]) => date);
  const clocks = [...text.matchAll(/\b(\d{1,2})(?::([0-5]\d))?\s*([ap])\.?m\.?\b|\b([01]?\d|2[0-3]):([0-5]\d)\b/gi)]
    .map(([, h12, m12, suffix, h24, m24]) => {
      const hour = h12 ? Number(h12) % 12 + (suffix?.toLowerCase() === "p" ? 12 : 0) : Number(h24);
      return `${String(hour).padStart(2, "0")}:${m12 ?? m24 ?? "00"}`;
    });
  if (/\bnoon\b/i.test(text)) clocks.push("12:00");
  if (/\bmidnight\b/i.test(text)) clocks.push("00:00");
  const offsets = [...text.matchAll(/\b(?:in\s+)?(\d+)\s*(minutes?|mins?|hours?|hrs?)\s*(?:from now|later)?\b/gi)]
    .map(([, amount, unit]) => Number(amount) * (unit!.toLowerCase().startsWith("h") ? 3_600_000 : 60_000));
  const today = getLocalTime(now).dateKey;
  const tomorrow = new Date(Date.parse(`${today}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  if (/\b(?:today|tonight)\b/i.test(text)) explicitDates.push(today);
  if (/\btomorrow\b/i.test(text)) explicitDates.push(tomorrow);
  const matches = (timestamp: number | null | undefined, requireClock: boolean) => {
    if (timestamp == null) return true;
    if (offsets.some((offset) => Math.abs(timestamp - now - offset) < 60_000)) return true;
    const value = getLocalTime(timestamp);
    if (explicitDates.length && !explicitDates.includes(value.dateKey)) return false;
    if (clocks.length) return clocks.includes(value.localTime);
    return !requireClock && explicitDates.length > 0;
  };
  return changes.every((change) =>
    matches("dueAtUtcMs" in change ? change.dueAtUtcMs : undefined, false) &&
    matches("remindAtUtcMs" in change ? change.remindAtUtcMs : undefined, true));
}

export function materializeBundleChange(
  change: WorkspaceBundleChange,
  timezone: string,
  resolveRef: (ref: string) => string,
): Exclude<AgentProposalPayload, { proposalType: "workspace.bundle" }> {
  switch (change.kind) {
    case "project.create":
      return { proposalType: change.kind, name: change.name, description: change.description };
    case "project.update":
      return { ...change, proposalType: change.kind };
    case "task.create":
    case "task.update":
      return {
        proposalType: "task.actions",
        timezone,
        actions: [{
          ...change,
          kind: change.kind === "task.create" ? "create" : "update",
          selected: true,
          title: change.kind === "task.create" ? change.title : change.title ?? change.taskTitle,
          projectId: change.projectRef ? resolveRef(change.projectRef) : change.projectId,
        }],
      };
    case "note.create":
      return {
        ...change, proposalType: change.kind, timezone,
        projectId: change.projectRef ? resolveRef(change.projectRef) : change.projectId,
      };
    case "note.update":
      return {
        ...change, proposalType: change.kind,
        projectId: change.projectRef ? resolveRef(change.projectRef) : change.projectId,
      };
    case "reminder.schedule": {
      const targetId = change.targetRef ? resolveRef(change.targetRef) : change.targetId;
      if (!targetId) throw new AgentValidationError("Choose the reminder's task or note.");
      return {
        proposalType: change.kind,
        targetId,
        targetType: change.targetType,
        targetTitle: change.targetTitle,
        remindAtUtcMs: change.remindAtUtcMs,
        timezone,
      };
    }
    case "reminder.reschedule":
      return {
        proposalType: "reminder.reschedule",
        reminderId: change.reminderId,
        expectedVersion: change.expectedVersion,
        targetType: change.targetType,
        targetTitle: change.targetTitle,
        remindAtUtcMs: change.remindAtUtcMs,
        timezone,
      };
    case "reminder.cancel":
      return {
        proposalType: "reminder.cancel",
        reminderId: change.reminderId,
        expectedVersion: change.expectedVersion,
        targetType: change.targetType,
        targetTitle: change.targetTitle,
        previousRemindAtUtcMs: change.previousRemindAtUtcMs,
      };
    case "habit.create":
      return {
        proposalType: "habit.create",
        title: change.title,
        description: change.description,
        category: change.category,
        cadenceType: change.cadenceType,
        scheduledDays: change.scheduledDays,
        weeklyTargetCount: change.weeklyTargetCount,
        preferredTime: change.preferredTime,
        energyNeed: change.energyNeed,
        place: change.place,
        tags: change.tags,
        linkedProjectId: change.linkedProjectRef ? resolveRef(change.linkedProjectRef) : change.linkedProjectId,
        linkedProjectName: change.linkedProjectName,
        autoSyncDailyTask: change.autoSyncDailyTask,
        targetYearMonth: change.targetYearMonth,
      };
    case "habit.update":
      return {
        proposalType: "habit.update",
        habitId: change.habitId,
        habitTitle: change.habitTitle,
        expectedUpdatedAt: change.expectedUpdatedAt,
        title: change.title,
        description: change.description,
        category: change.category,
        cadenceType: change.cadenceType,
        scheduledDays: change.scheduledDays,
        weeklyTargetCount: change.weeklyTargetCount,
        preferredTime: change.preferredTime,
        energyNeed: change.energyNeed,
        place: change.place,
        tags: change.tags,
        linkedProjectId: change.linkedProjectRef ? resolveRef(change.linkedProjectRef) : change.linkedProjectId,
        linkedProjectName: change.linkedProjectName,
        autoSyncDailyTask: change.autoSyncDailyTask,
        isArchived: change.isArchived,
      };
    case "habit.check_in":
      return {
        proposalType: "habit.check_in",
        dateKey: change.dateKey,
        timezone,
        entries: change.entries.map((entry) => ({
          habitId: entry.habitRef ? resolveRef(entry.habitRef) : entry.habitId!,
          habitTitle: entry.habitTitle ?? "Habit",
          status: entry.status,
          note: entry.note ?? null,
          missReason: entry.missReason ?? null,
          remindAtUtcMs: entry.remindAtUtcMs ?? null,
        })),
      };
    case "operation.create_draft":
      return {
        proposalType: "operation.create_draft",
        title: change.title,
        summary: change.summary,
        domain: change.domain,
        difficulty: change.difficulty,
        estimatedMinutes: change.estimatedMinutes,
        tags: change.tags,
        prerequisites: change.prerequisites,
        variables: change.variables,
        visibility: "private",
        steps: change.steps,
        secretScanFindings: change.secretScanFindings,
        citations: change.citations,
      };
    case "operation.revise_draft":
      return {
        proposalType: "operation.revise_draft",
        operationId: change.operationId,
        operationTitle: change.operationTitle,
        expectedEditVersion: change.expectedEditVersion,
        saveAsCopy: change.saveAsCopy,
        metadata: change.metadata,
        changes: change.changes,
        secretScanFindings: change.secretScanFindings,
      };
  }
}
