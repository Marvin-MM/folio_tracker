/**
 * Strict no-jargon response contract.
 *
 * Panda must speak in product terms ("I can't do that from chat yet") and never
 * describe its plumbing ("the tools exposed to me", "function call", "system
 * prompt"). Instructions are the first line of defense; this module is the
 * last: it audits text (tests) and rewrites leaked phrases in the live stream.
 */

/** Internal identifiers → user-facing wording. */
const INTERNAL_NAME_LABELS: Readonly<Record<string, string>> = {
  ui_snapshot: "page view",
  ui_query: "page view",
  ui_act: "page controls",
  getWorkspaceSnapshot: "workspace overview",
  getWorkspaceAnalytics: "workspace metrics",
  getHabitAnalyticsRange: "habit analytics",
  render_workspace_visual: "chart",
  renderVisualReport: "chart",
  generate_sandboxed_ui: "interactive view",
  kpi_strip: "headline numbers",
  comparison_table: "comparison",
  progress_list: "progress list",
  readWorkspace: "workspace records",
  readNote: "note",
  getTasks: "task list",
  findWritableTasks: "task lookup",
  findWritableProjects: "project lookup",
  findWritableNotes: "note lookup",
  findWritableHabits: "habit lookup",
  findWritableReminders: "reminder lookup",
  findAssignableMembers: "member lookup",
  findOwnedOperations: "Operation lookup",
  resolveLocalTimes: "time conversion",
  getHabitsForDate: "today's habits",
  getHabitMonthSummary: "monthly habit summary",
  getHabitCircleStatus: "Habit Circle status",
  listOperationRuns: "Operation runs",
  semanticSearchWorkspace: "workspace search",
  getOperationDetails: "Operation details",
  researchOperationTopic: "web research",
  proposeTaskActions: "task changes",
  proposeNoteCreate: "new note",
  proposeNoteUpdate: "note update",
  proposeProjectChange: "project change",
  proposeReminderChange: "reminder change",
  proposeHabitChange: "habit change",
  proposeWorkspaceBundle: "workspace plan",
  proposeHabitCheckIn: "habit check-in",
  proposeHabitMonthRollover: "monthly habit rollover",
  proposeOperationDraft: "Operation draft",
  proposeOperationRevision: "Operation revision",
};

const NAME_ALTERNATION = Object.keys(INTERNAL_NAME_LABELS).join("|");
const NAME_PATTERN = new RegExp(`\\b(?:${NAME_ALTERNATION})\\b(?:\\s+(?:tool|function))?`, "g");
/** "call the readWorkspace function" → "check your workspace records". */
const VERB_NAME_PATTERN = new RegExp(`\\b(call|use|run|invoke|query)(ing|s|ed)?\\s+(?:the\\s+|my\\s+)?(${NAME_ALTERNATION})\\b(?:\\s+(?:tool|function))?`, "gi");

interface JargonRule {
  readonly name: string;
  readonly pattern: RegExp;
  readonly replacement: string;
}

/** Order matters: longer, more specific phrases first. */
const JARGON_RULES: readonly JargonRule[] = [
  {
    name: "tools_exposed",
    pattern: /,?\s*\b(?:with|using|given|based on)\s+(?:the\s+|my\s+)?(?:tools?|functions?|capabilities)\s+(?:i\s+(?:have|currently\s+have|can\s+use)|(?:that\s+are\s+|currently\s+)?(?:available|exposed|loaded|enabled|provided)(?:\s+to\s+me)?)(?:\s+(?:here|right\s+now|in\s+this\s+(?:turn|chat|conversation)))?,?/gi,
    replacement: " ",
  },
  {
    name: "missing_tool",
    pattern: /\bI\s+(?:don['’]t|do\s+not|currently\s+don['’]t)\s+have\s+(?:a|an|the|any)\s+[\w\s/-]{0,48}?(?:tool|function|endpoint|capability)(?:\s+(?:loaded|available|exposed|enabled|for\s+that|for\s+this))*/gi,
    replacement: "that isn't available from chat yet",
  },
  {
    name: "tool_not_available",
    pattern: /\b(?:the|a|an|that|this)\s+[\w-]{0,32}\s*(?:tool|function)\s+(?:is(?:n['’]t|\s+not)\s+(?:available|loaded|exposed|enabled)|(?:wasn['’]t|was\s+not)\s+(?:loaded|available|provided))/gi,
    replacement: "that isn't something I can do from chat yet",
  },
  {
    name: "tools_noun_phrase",
    pattern: /\b(?:the\s+|my\s+)?(?:tools?|functions?)\s+(?:(?:that\s+)?(?:are\s+|is\s+)?(?:currently\s+)?(?:available|exposed|loaded|given|provided)\s+(?:to\s+me|here)|i\s+(?:have\s+access\s+to|was\s+given))/gi,
    replacement: "what I can do here",
  },
  { name: "tool_call", pattern: /\b(?:tool|function)\s+(?:calls?|calling|results?|outputs?|invocations?)\b/gi, replacement: "lookup" },
  { name: "call_the_tool", pattern: /\b(?:call(?:ing)?|invok(?:e|ing)|run(?:ning)?|us(?:e|ing))\s+(?:the|a|an|this|that)\s+(?:tool|function)\b/gi, replacement: "checking" },
  { name: "system_prompt", pattern: /\b(?:my\s+|the\s+)?(?:system\s+prompt|system\s+message|developer\s+message|hidden\s+instructions)\b/gi, replacement: "my guidance" },
  { name: "json_schema", pattern: /\bJSON\s+schemas?\b/gi, replacement: "format" },
  { name: "untrusted_tag", pattern: /<\/?untrusted_data[^>]*>/gi, replacement: "" },
  { name: "context_window", pattern: /\b(?:context\s+window|token\s+limit|in\s+this\s+turn)\b/gi, replacement: "here" },
];

/** Returns the names of every jargon rule (and internal identifier) present in `text`. */
export function findInternalJargon(text: string): string[] {
  const found = new Set<string>();
  for (const rule of JARGON_RULES) {
    rule.pattern.lastIndex = 0;
    if (rule.pattern.test(text)) found.add(rule.name);
    rule.pattern.lastIndex = 0;
  }
  NAME_PATTERN.lastIndex = 0;
  if (NAME_PATTERN.test(text)) found.add("internal_identifier");
  NAME_PATTERN.lastIndex = 0;
  if (/\btools?\s+(?:exposed|loaded|available)\b|\bexposed\s+to\s+me\b|\bfunction\s+call\b|\bsystem\s+prompt\b|\bJSON\s+schema\b/i.test(text)) {
    found.add("plumbing_phrase");
  }
  return [...found];
}

function tidy(text: string, lead: string, midSentence: boolean): string {
  // Keep the ORIGINAL leading whitespace: streamed sentences rely on it to stay separated.
  const body = text
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/^[,;:]\s*/, "")
    .replace(/^\s+/, "")
    .replace(/([.!?]\s+|\n)([a-z])/g, (_match, punct: string, char: string) => `${punct}${char.toUpperCase()}`);
  return lead + (midSentence ? body : body.charAt(0).toUpperCase() + body.slice(1));
}

/** Rewrites internal plumbing language into product language. Idempotent. */
export function scrubInternalJargon(text: string, options: { readonly midSentence?: boolean } = {}): string {
  if (!text) return text;
  let output = text;
  for (const rule of JARGON_RULES) {
    rule.pattern.lastIndex = 0;
    output = output.replace(rule.pattern, rule.replacement);
  }
  VERB_NAME_PATTERN.lastIndex = 0;
  output = output.replace(VERB_NAME_PATTERN, (_match, _verb: string, suffix: string | undefined, name: string) => {
    const verb = suffix === "ing" ? "checking" : suffix === "ed" ? "checked" : suffix === "s" ? "checks" : "check";
    return `${verb} your ${INTERNAL_NAME_LABELS[name] ?? "workspace"}`;
  });
  NAME_PATTERN.lastIndex = 0;
  output = output.replace(NAME_PATTERN, (match) => {
    const key = match.replace(/\s+(?:tool|function)$/i, "");
    return INTERNAL_NAME_LABELS[key] ?? match;
  });
  return output === text ? text : tidy(output, /^\s*/.exec(text)?.[0] ?? "", options.midSentence ?? false);
}

type Chunk = Record<string, unknown> & { type?: unknown };

const SENTENCE_BOUNDARY = /[.!?](?=\s)|\n/g;
/** Released text always stays this far behind, so a phrase is never cut before it can be recognized. */
const HOLDBACK = 48;
/** Words every rule above contains (or opens with): their sentence is held until it is complete. */
const SUSPICIOUS = new RegExp(
  `\\b(?:tools?|functions?|endpoints?|capabilit(?:y|ies)|prompt|(?:system|developer)\\s+message|hidden\\s+instructions|JSON|schemas?|context\\s+window|token\\s+limit|in\\s+this\\s+turn|${NAME_ALTERNATION})\\b|untrusted_data|\\bI\\s+(?:don['’]t|do\\s+not|currently\\s+don['’]t)\\s+have\\b`,
  "i",
);
const MAX_BUFFER = 360;

/**
 * Scrubs assistant text as it streams. Ordinary prose is released word by word,
 * a few words behind the model; only a sentence that contains plumbing language
 * is held until it ends. Non-text chunks pass through in order (any buffered
 * text is flushed before them).
 */
export function createJargonScrubTransform(): TransformStream<unknown, unknown> {
  const buffers = new Map<string, { text: string; midSentence: boolean }>();
  const release = (controller: TransformStreamDefaultController<unknown>, id: string, all: boolean) => {
    const state = buffers.get(id);
    if (!state?.text) return;
    let sentenceEnd = 0;
    if (all) {
      sentenceEnd = state.text.length;
    } else {
      SENTENCE_BOUNDARY.lastIndex = 0;
      for (const match of state.text.matchAll(SENTENCE_BOUNDARY)) sentenceEnd = match.index + match[0].length;
    }
    let cut = sentenceEnd;
    const open = state.text.slice(sentenceEnd);
    if (!all && (!SUSPICIOUS.test(open) || open.length > MAX_BUFFER)) {
      const boundary = open.lastIndexOf(" ", open.length - HOLDBACK);
      if (boundary > 0) cut = sentenceEnd + boundary;
    }
    if (cut <= 0) return;
    const ready = state.text.slice(0, cut);
    const scrubbed = scrubInternalJargon(ready, { midSentence: state.midSentence });
    buffers.set(id, { text: state.text.slice(cut), midSentence: cut > sentenceEnd || (sentenceEnd === 0 && state.midSentence) });
    if (scrubbed) controller.enqueue({ type: "text-delta", id, delta: scrubbed });
  };
  return new TransformStream<unknown, unknown>({
    transform(raw, controller) {
      const chunk = raw as Chunk;
      if (chunk?.type === "text-delta" && typeof chunk.delta === "string") {
        const id = String(chunk.id ?? "text");
        const state = buffers.get(id) ?? { text: "", midSentence: false };
        buffers.set(id, { ...state, text: state.text + chunk.delta });
        release(controller, id, false);
        return;
      }
      if (chunk?.type === "text-end") {
        release(controller, String(chunk.id ?? "text"), true);
        controller.enqueue(raw);
        return;
      }
      for (const id of buffers.keys()) release(controller, id, true);
      controller.enqueue(raw);
    },
    flush(controller) {
      for (const id of buffers.keys()) release(controller, id, true);
    },
  });
}

/** Scrubs persisted assistant parts (text only). */
export function scrubAssistantParts<T extends Record<string, unknown>>(parts: readonly T[]): T[] {
  return parts.map((part) =>
    part.type === "text" && typeof part.text === "string"
      ? { ...part, text: scrubInternalJargon(part.text) }
      : part);
}
