import { WorkspaceAnalyticsInputSchema, WorkspaceReadInputSchema, type WorkspaceAnalyticsInput, type WorkspaceReadInput, type WorkspaceReadResult } from "@repo/contracts";

type Entity = WorkspaceReadInput["entities"][number];
const entityNames: Readonly<Record<string, Entity>> = {
  project: "projects", task: "tasks", note: "notes", reminder: "reminders", habit: "habits",
  operation: "operations", blueprint: "operations", todo: "tasks",
};
const entities = "(?:projects?|tasks?|notes?|reminders?|habits?|operations?|blueprints?|todos?)";
const entityList = entities + "(?:(?:,\\s*(?:and\\s+)?|\\s+and\\s+)" + entities + "){0,5}";
const plainInventory = new RegExp(
  "^(?:please\\s+)?(how many|count|list|show(?: me)?|which|what(?: are)?)\\s+" +
  "(?:(?:all|my|the)\\s+)*(?:(open|completed|active|archived|scheduled|snoozed|sent|cancelled|owned|shared|personal)\\s+)?(" +
  entityList + ")(?:\\s+(do i have|are there|i own|shared with me|am i a member of|i have))?" +
  "(?:\\s+(in my workspace|in this workspace|across my workspace|in this project|in each project|by project))?[?.!]?$", "i",
);

function parsePlainInventory(text: string): WorkspaceReadInput | null {
  const normalized = text.trim().replace(/\s+/g, " ").toLowerCase()
    .replace(/^(?:can|could|would) you (?:please )?/, "")
    .replace(/^(?:please )?(?:tell|show|give) me (?=how many|what|which|(?:the )?(?:total )?number of )/, "")
    .replace(/^(?:what(?: is|'s) )?(?:the )?(?:total )?number of /, "how many ")
    .replace(/\bdo i currently have\b/, "do i have");
  if (/^(?:please )?(?:show(?: me)? |give me )?(?:an? )?(?:workspace overview|overview of (?:my |the )?workspace)[?.!]?$/.test(normalized)) {
    return WorkspaceReadInputSchema.parse({
      entities: ["projects", "tasks", "notes", "reminders", "habits", "operations"], mode: "count",
    });
  }
  const schedule = /^(?:please )?(how many|count|list|which|show(?: me)?|what(?: are)?) (?:of )?(?:my |the )?(?:(overdue|upcoming) )?(tasks|reminders)(?: (?:are )?(?:due )?(today|tomorrow|upcoming|overdue))?[?.!]?$/i.exec(normalized);
  if (schedule && (schedule[2] || schedule[4])) {
    return WorkspaceReadInputSchema.parse({
      entities: [schedule[3]], schedule: schedule[2] ?? schedule[4],
      mode: schedule[1] === "how many" || schedule[1] === "count" ? "count" : "list",
    });
  }
  if (/^(?:please )?(?:how many|count(?: my)?) reminders? (?:are )?(?:attached|linked) to (?:my )?(?:tasks (?:vs\.?|or|and) notes|notes (?:vs\.?|or|and) tasks)[?.!]?$/.test(normalized)) {
    return WorkspaceReadInputSchema.parse({ entities: ["reminders"], mode: "by_target" });
  }
  const match = plainInventory.exec(normalized);
  if (!match) return null;
  const [, prefix, qualifier, names, ownership, where] = match;
  const requested = [...names!.matchAll(new RegExp(entities, "g"))].map(([name]) => entityNames[name.replace(/s$/, "")]!);
  const isCount = prefix === "how many" || prefix === "count";
  const grouped = where === "by project" || where === "in each project";
  const scope = where === "in this project" ? "project" : qualifier === "personal" ? "personal"
    : qualifier === "owned" || ownership === "i own" ? "owned"
    : ownership === "shared with me" ? "joined" : qualifier === "shared" ? "shared" : "workspace";
  const status = qualifier === "completed" ? requested.length === 1 && requested[0] === "reminders" ? "sent" : "done"
    : qualifier === "active" && requested.length === 1 && requested[0] === "tasks" ? "open"
    : qualifier && ["open", "active", "archived", "scheduled", "snoozed", "sent", "cancelled"].includes(qualifier) ? qualifier
    : /\ball (?:my )?reminders?\b/.test(normalized) ? "all"
    : undefined;
  return WorkspaceReadInputSchema.parse({
    entities: requested, scope, mode: grouped ? "by_project" : isCount ? "count" : "list", status,
    includeArchived: qualifier === "archived",
  });
}

function identifyProjectScope(text: string) {
  const input = text.trim().replace(/\s+/g, " ").replace(/[?.!]+$/, "");
  const currentPrefix = /^(?:for|in|within) (?:this|the current) project,\s*(.+)$/i.exec(input);
  const currentSuffix = / (?:for|in|within) (?:this|the current) project$/i.exec(input);
  if (currentPrefix || currentSuffix) {
    return { projectName: undefined, currentProject: true, question: currentPrefix?.[1] ?? input.slice(0, currentSuffix!.index) };
  }
  const prefix = /^(?:for|in|within) (?:the )?(?:project ([^,]{1,120})|([^,]{1,120}) project),\s*(.+)$/iu.exec(input);
  const suffix = prefix ? null : /^(.+?) (?:in|under|within|for) (?:the )?(?:project ([^,]{1,120})|([^,]{1,120}) project)$/iu.exec(input);
  const projectName = (prefix ? prefix[1] ?? prefix[2] : suffix?.[2] ?? suffix?.[3])?.replace(/^["“]|["”]$/g, "").trim();
  const question = prefix?.[3] ?? suffix?.[1] ?? input;
  return { projectName, question, currentProject: false };
}

export function parseWorkspaceInventoryQuestion(text: string): WorkspaceReadInput | null {
  const plain = parsePlainInventory(text);
  if (plain) return plain;

  const { projectName, currentProject, question } = identifyProjectScope(text);
  const scope = projectName || currentProject ? "project" : "workspace";
  const scoped = scope === "project" ? parsePlainInventory(question) : null;
  if (scoped && scoped.scope === "workspace") return { ...scoped, scope: "project", projectName };

  const matchingReminders = /^(?:list|which|show(?: me)?) (?:my |the )?reminders(?: (?:are|that are))? (?:attached to|linked to|for|on) (?:my |the )?(tasks|notes)$/i.exec(question);
  if (matchingReminders) {
    return WorkspaceReadInputSchema.parse({
      entities: ["reminders"], mode: "list", scope,
      projectName, target: matchingReminders[1]?.toLowerCase() === "tasks" ? "task" : "note",
    });
  }
  const itemsWithReminders = /^(?:list|which|show(?: me)?) (?:my |the )?(tasks|notes) (?:have|with) (?:active )?reminders$/i.exec(question);
  if (itemsWithReminders) {
    return WorkspaceReadInputSchema.parse({
      entities: [itemsWithReminders[1]?.toLowerCase()], mode: "list", scope,
      projectName, includeReminderCounts: true, withReminders: true,
    });
  }

  const isRelationship = /\b(?:flow|diagram|relationships?|linked|attached)\b/i.test(question);
  if (!isRelationship || !/^(?:(?:can|could|would) you )?(?:please )?(?:show|draw|list|which|what)\b/i.test(question) ||
    /\b(?:create|add|update|schedule|remove|delete|assign|rename|make|draft|edit|move)\b/i.test(question)) return null;
  const hasNotes = /\bnotes?\b/i.test(question);
  const hasTasks = /\b(?:tasks?|todos?)\b/i.test(question);
  const hasReminders = /\breminders?\b/i.test(question);
  if (!hasReminders || (!hasNotes && !hasTasks)) return null;
  const requested: Entity[] = [
    ...(/\bprojects?\b/i.test(question) && scope === "workspace" ? ["projects" as const] : []),
    ...(hasTasks ? ["tasks" as const] : []),
    ...(hasNotes ? ["notes" as const] : []),
    "reminders",
  ];
  const target = hasNotes !== hasTasks ? hasNotes ? "note" : "task" : undefined;
  const safe = WorkspaceReadInputSchema.safeParse({
    entities: requested, mode: "flow", scope,
    projectName, includeReminderCounts: true, target,
  });
  return safe.success ? safe.data : null;
}

const chartMetrics = {
  "task status": "task_status",
  "tasks by status": "task_status",
  "task priority": "task_priority_breakdown",
  "task priorities": "task_priority_breakdown",
  "tasks by priority": "task_priority_breakdown",
  "tasks by project": "project_task_breakdown",
  "project tasks": "project_task_breakdown",
  "task completions": "task_completion",
  "task completion trend": "task_completion",
  "completion trend": "task_completion",
  "reminder status": "reminder_status",
  "reminders by status": "reminder_status",
  "habit check-ins": "habit_checkins",
  "habit checkins": "habit_checkins",
  "habit trend": "habit_daily_trend",
  "habit completion trend": "habit_daily_trend",
  "daily habit trend": "habit_daily_trend",
  "workspace overview": "overview",
  "workspace metrics": "overview",
  "workspace analytics": "overview",
  "workspace dashboard": "overview",
} as const;

export function parseWorkspaceAnalyticsQuestion(text: string): WorkspaceAnalyticsInput | null {
  const { projectName, currentProject, question } = identifyProjectScope(text);
  let command = question.toLowerCase()
    .replace(/^(?:can|could|would) you (?:please )?/, "")
    .replace(/^(?:please )?(?:show(?: me)?|give me|display|plot|graph|chart|visualize) (?:a |the )?/, "")
    .replace(/^(?:chart|graph|plot|breakdown) (?:of|for|showing) (?:my |the )?/, "")
    .replace(/^my /, "");
  const personal = /^personal /.test(command);
  command = command.replace(/ (?:in|for) (?:this project|(?:my|the) workspace)$/, "").replace(/^personal /, "");
  const range = / (?:over |in |for )?(?:the )?(?:last|past) (\d{1,2}) days?$/.exec(command);
  if (range) command = command.slice(0, range.index);
  const metric = chartMetrics[command as keyof typeof chartMetrics];
  if (!metric || range && metric !== "task_completion" && metric !== "habit_checkins" && metric !== "habit_daily_trend") return null;
  const result = WorkspaceAnalyticsInputSchema.safeParse({
    metric, projectName, scope: projectName || currentProject ? "project" : personal ? "personal" : "workspace",
    days: range ? Number(range[1]) : undefined,
  });
  return result.success ? result.data : null;
}

export function wantsWorkspaceFacts(text: string) {
  return /\b(?:how many|what|which|list|show|count|compare|breakdown|inventory|overview|metrics|stats|analytics|diagram|chart|graph|flow|tell me|do i have|are there|give me|summarize)\b/i.test(text);
}

const workspaceFollowup = /^(?:please )?(?:(?:show (?:me )?)?(?:more|(?:the )?next page)|(?:and )?how many(?: (?:are there|is that|in total))?|(?:and )?(?:which ones|what about the ones) (?:are )?shared with me|what about this project)[?.!]?$/i;

export function isWorkspaceInventoryFollowup(text: string) {
  return workspaceFollowup.test(text.trim());
}

export function continueWorkspaceInventory(text: string, previous: WorkspaceReadResult): WorkspaceReadInput | null {
  const normalized = text.trim().toLowerCase();
  const query = previous.query;
  if (/\b(?:more|next page)\b/.test(normalized)) {
    const offset = query.offset + query.limit;
    return previous.sections.some(({ hasMore }) => hasMore) && offset <= 10_000 ? { ...query, offset } : null;
  }
  if (/\bhow many\b/.test(normalized)) return { ...query, mode: "count", offset: 0 };
  if (/\bshared with me\b/.test(normalized)) return { ...query, scope: "joined", projectName: undefined, mode: "list", offset: 0 };
  if (/\bthis project\b/.test(normalized)) return { ...query, scope: "project", projectName: undefined, offset: 0 };
  return null;
}
