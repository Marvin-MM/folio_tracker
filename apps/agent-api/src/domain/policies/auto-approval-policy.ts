import type { AgentProposalPayload } from "@repo/contracts";

export interface AutoApprovalHabit {
  readonly id: string;
  readonly title: string;
  readonly preferredTime?: string | null;
  readonly hasLog: boolean;
}

const FILLER = new Set([
  "a", "am", "an", "and", "as", "at", "by", "expected", "habit", "i", "it", "my",
  "new", "on", "pm", "the", "to", "today", "up", "was", "with",
]);
const HABIT_VERBS: Record<string, string> = {
  woke: "wake", waking: "wake", learnt: "learn", learned: "learn", learning: "learn",
  words: "word", read: "read", reading: "read", ran: "run", running: "run",
  exercised: "exercise", exercising: "exercise", meditated: "meditate",
};

function normalize(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function mentions(text: string, label: string | null | undefined): boolean {
  const name = label && normalize(label);
  return Boolean(name && ` ${normalize(text)} `.includes(` ${name} `));
}

function matchesNamedLiteral(text: string, title: string): boolean {
  const literal = normalize(title);
  return Boolean(literal && ["called", "named", "titled"].some((marker) => mentions(text, `${marker} ${title}`)));
}

export function resolveRequestedTaskTitle(text: string, proposedTitle: string): string {
  const wrapped = proposedTitle.match(/^(?:(?:create|add|make)\s+)?(?:a\s+)?(?:personal\s+)?task\s*[:–-]?\s+["“'‘](.+)["”'’]$/is);
  const title = wrapped?.[1]?.trim();
  return title && matchesNamedLiteral(text, title) ? title : proposedTitle;
}

function withoutNamedLiterals(text: string, payload: AgentProposalPayload): string {
  let names: readonly string[] = [];
  if (payload.proposalType === "task.actions") names = payload.actions.map(({ title }) => title);
  if (payload.proposalType === "note.create") names = [payload.title];
  if (payload.proposalType === "project.create") names = [payload.name];
  if (payload.proposalType === "operation.create_draft") names = [payload.title];
  const normalized = normalize(text);
  return names.reduce((subject, title) => {
    if (!matchesNamedLiteral(text, title)) return subject;
    return subject.replace(new RegExp(`\\b(called|named|titled) ${normalize(title)}(?= |$)`, "gu"), "$1");
  }, normalized);
}

function habitWords(text: string): string[] {
  return [...new Set(normalize(text).split(" ")
    .map((word) => HABIT_VERBS[word] ?? word)
    .filter((word) => word.length > 1 && !FILLER.has(word) && !/^\d/.test(word)))];
}

function habitMatch(
  phrase: string,
  habits: readonly AutoApprovalHabit[],
) {
  const words = new Set(habitWords(phrase));
  const candidates = habits.filter(({ title }) => {
    const titleWords = habitWords(title);
    return titleWords.length > 0 && titleWords.every((word) => words.has(word));
  });
  return candidates.length === 1 ? candidates[0] : undefined;
}

function resemblesLateCheckIn(clause: string, habit: AutoApprovalHabit): boolean {
  if (!/\b(?:wake|woke)\b/i.test(clause)) return false;
  const expected = habit.preferredTime?.match(/^(\d{1,2}):(\d{2})$/);
  const reported = clause.match(/\bat\s+(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?\b/i);
  if (!expected || !reported) return false;
  const hour = Number(reported[1]);
  const minute = Number(reported[2] ?? 0);
  const suffix = reported[3]?.[0]?.toLowerCase();
  if (minute > 59 || (suffix ? hour < 1 || hour > 12 : hour > 23)) return true;
  const localHour = suffix ? hour % 12 + (suffix === "p" ? 12 : 0) : hour;
  return localHour * 60 + minute > Number(expected[1]) * 60 + Number(expected[2]);
}

function checkHabitApproval(
  text: string,
  payload: Extract<AgentProposalPayload, { proposalType: "habit.check_in" }>,
  today: string,
  habits: readonly AutoApprovalHabit[],
): boolean {
  if (payload.dateKey !== today || /\b(?:yesterday|tomorrow|last week|next week)\b/i.test(text)) return false;
  const clauses = text.split(/[;!?\n]|\.(?=\s|$)|\band\b|\bbut\b|\balso\b/gi).filter((clause) => clause.trim());
  const reported = new Map<string, Set<"done" | "missed" | "skipped">>();
  for (const clause of clauses) {
    const habit = habitMatch(clause, habits);
    if (!habit) continue;
    if (/\b(?:did not|didn['’]t|never)\s+(?:skip|miss|fail)\b/i.test(clause)) return false;
    const status = /\bskip(?:ped)?\b/i.test(clause) ? "skipped"
      : /\b(?:missed|failed|did not|didn['’]t)\b/i.test(clause) ? "missed"
        : !/\b(?:not|haven['’]t|plan|will|might)\b/i.test(clause) &&
          /\b(?:managed|completed|finished|done|did|woke|learned|learnt|read|ran|exercised|meditated|checked in)\b/i.test(clause)
          ? "done" : null;
    if (!status) continue;
    if (habit.hasLog || (status === "done" && resemblesLateCheckIn(clause, habit))) return false;
    const statuses = reported.get(habit.id) ?? new Set();
    statuses.add(status);
    reported.set(habit.id, statuses);
  }
  if (reported.size !== payload.entries.length) return false;
  return payload.entries.every((entry) => {
    const statuses = reported.get(entry.habitId);
    return entry.status !== "remind_later" && statuses?.size === 1 && statuses.has(entry.status);
  });
}

const CREATE_INTENT = /\b(?:create|add|make|draft|write|capture|set up|remember to)\b/i;
const CHANGE_INTENT = /\b(?:update|rename|change|move|reschedule|append|edit|revise|replace|assign|complete|mark|finish|set|add)\b/i;
const UNCLEAR_OR_HIGH_IMPACT = /\b(?:maybe|perhaps|if possible|not sure|delete|archive|publish|share publicly|invite|remove access)\b/i;
const NON_ACTION_REQUEST = /\b(?:do not|don t|dont|never|must not|should i|should we|would it|what if|could i)\b/i;
const COMPLETION_INTENT = /\b(?:complete|done|finish(?:ed)?)\b/i;

export function isClearAutoApproval(input: {
  readonly text: string;
  readonly payload: AgentProposalPayload;
  readonly today: string;
  readonly habits?: readonly AutoApprovalHabit[];
  readonly activeProjectId?: string;
  readonly activeEntityId?: string;
  readonly actorId?: string;
}): boolean {
  const { text, payload } = input;
  const intent = withoutNamedLiterals(text, payload);
  if (!text.trim() || text.includes("?") || NON_ACTION_REQUEST.test(intent) || UNCLEAR_OR_HIGH_IMPACT.test(intent)) return false;

  switch (payload.proposalType) {
    case "habit.check_in":
      return checkHabitApproval(text, payload, input.today, input.habits ?? []);
    case "task.actions":
      return payload.actions.every((action) => {
        if (action.selected === false) return true;
        if (action.status === "archived") return false;
        if (action.status === "in_progress" && !/\b(?:start|in progress)\b/i.test(text)) return false;
        if (action.status === "todo" && action.kind !== "create" &&
          !/\b(?:reopen|mark (?:as )?(?:incomplete|to[ -]?do)|move back to (?:to[ -]?do|open))\b/i.test(text)) return false;
        if (action.priority && action.priority !== "none" && !mentions(text, `${action.priority} priority`)) return false;
        if (action.priority === "none" && action.kind !== "create" &&
          !/\b(?:clear|remove|unset)\b[^.!?]{0,50}\bpriority\b|\bno priority\b/i.test(text)) return false;
        if ((action.kind === "complete" || action.status === "done") && !COMPLETION_INTENT.test(text)) return false;
        const description = action.description?.trim();
        if (description && !mentions(text, description)) return false;
        if (action.kind !== "create" && action.description !== undefined && !description &&
          !/\b(?:clear|remove|unset)\b[^.!?]{0,50}\bdescription\b/i.test(text)) return false;
        if (action.projectId && (description || action.note)) return false;
        if (action.note?.content && !mentions(text, action.note.content)) return false;
        if (action.kind !== "create" && action.dueAtUtcMs === null &&
          !/\b(?:clear|remove|unset)\b[^.!?]{0,50}\b(?:due date|deadline)\b/i.test(text)) return false;
        const title = action.kind === "create" ? action.title : action.taskTitle;
        if (!mentions(text, title) &&
          !(action.taskId && action.taskId === input.activeEntityId && /\b(?:this|current) task\b/i.test(text))) return false;
        if (action.kind === "update" && action.title !== title && !mentions(text, action.title)) return false;
        if (action.kind === "create" && action.projectId && !mentions(text, action.projectName) &&
          !(action.projectId === input.activeProjectId && /\b(?:this|current) project\b/i.test(text))) return false;
        if (action.assigneeId === null && action.kind !== "create" && !/\bunassign\b/i.test(text)) return false;
        if (action.assigneeId && !mentions(text, action.assigneeName) &&
          !(action.assigneeId === input.actorId && /\b(?:myself|assign(?: it)? to me)\b/i.test(text))) return false;
        if (action.note && !mentions(text, action.note.title)) return false;
        if ((action.remindAtUtcMs || action.note?.remindAtUtcMs) &&
          !/\b(?:remind|reminder|alert|notify)\b/i.test(text)) return false;
        if (action.dueAtUtcMs && !/\b(?:due|deadline|by|today|tomorrow|tonight|reschedule)\b|\d:\d/i.test(text)) return false;
        if (action.kind === "create") return CREATE_INTENT.test(text);
        if (action.kind === "complete") return true;
        return CHANGE_INTENT.test(text);
      });
    case "note.create":
      return CREATE_INTENT.test(text) && mentions(text, payload.title) && !payload.projectId &&
        (!payload.content || mentions(text, payload.content)) &&
        (!payload.remindAtUtcMs || /\b(?:remind|reminder|alert|notify)\b/i.test(text));
    case "note.update":
      return CHANGE_INTENT.test(text) && mentions(text, payload.noteTitle) &&
        (payload.title === undefined || mentions(text, payload.title)) &&
        (payload.append === undefined || mentions(text, payload.append)) &&
        (payload.content === undefined || (mentions(text, payload.content) && /\breplace\b/i.test(text)));
    case "project.create":
      return CREATE_INTENT.test(text) && mentions(text, payload.name) &&
        (!payload.description || mentions(text, payload.description));
    case "project.update":
      return CHANGE_INTENT.test(text) &&
        (mentions(text, payload.projectName) ||
          (payload.projectId === input.activeProjectId && /\b(?:this|current) project\b/i.test(text))) &&
        (payload.name === undefined || mentions(text, payload.name)) &&
        (payload.description === undefined || (payload.description === null
          ? /\b(?:clear|remove|unset)\b[^.!?]{0,50}\bdescription\b/i.test(text)
          : mentions(text, payload.description)));
    default:
      return false;
  }
}
