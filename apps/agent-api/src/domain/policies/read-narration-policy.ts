import type { WorkspaceAnalyticsResult, WorkspaceReadResult } from "@repo/contracts";

/**
 * Written answers for reads that need no model. Every figure is copied from the
 * verified result, so the sentence can never disagree with the records below it.
 */
const formatNumber = new Intl.NumberFormat("en");

const NOUNS: Record<WorkspaceReadResult["sections"][number]["entity"], readonly [string, string]> = {
  projects: ["project", "projects"],
  tasks: ["task", "tasks"],
  notes: ["note", "notes"],
  reminders: ["reminder", "reminders"],
  habits: ["habit", "habits"],
  operations: ["Operation", "Operations"],
};

const STATUS_WORDS: Record<string, string> = {
  open: "open", todo: "to-do", in_progress: "in-progress", done: "completed", archived: "archived", active: "active",
  pending_far: "future", scheduled: "scheduled", snoozed: "snoozed", sent: "sent", cancelled: "cancelled",
};

function joinWords(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return items.length === 2 ? items.join(" and ") : `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
}

export function describeWorkspaceRead(result: WorkspaceReadResult): string {
  const { query, sections, mode } = result;
  const describe = ({ entity, total }: WorkspaceReadResult["sections"][number]) => {
    const dated = entity === "tasks" || entity === "reminders";
    const status = dated && query.status ? STATUS_WORDS[query.status] : undefined;
    const prefix = dated && (query.schedule === "overdue" || query.schedule === "upcoming") ? query.schedule : undefined;
    const suffix = dated && (query.schedule === "today" || query.schedule === "tomorrow")
      ? `${entity === "tasks" ? "due" : "for"} ${query.schedule}` : undefined;
    const noun = NOUNS[entity][total === 1 ? 0 : 1];
    return { total, phrase: [prefix, status, noun, suffix].filter(Boolean).join(" ") };
  };
  const described = sections.map(describe);
  const single = described.length === 1 ? described[0]! : null;
  if (single?.total === 0 || described.every(({ total }) => total === 0)) {
    return `I found no ${joinWords(described.map(({ phrase }) => phrase)).replace(/ and ([^,]*)$/, " or $1")}.`;
  }
  const found = joinWords(described.map(({ total, phrase }) => `**${formatNumber.format(total)}** ${phrase}`));
  const section = single ? sections[0]! : null;
  const groups = section?.groups.filter(({ count }) => count > 0) ?? [];
  const across = mode === "by_project" && groups.length > 1 ? `, spread across ${groups.length} projects` : "";
  const partial = section && section.hasMore && section.rows.length > 0
    ? query.offset > 0 ? ` Here are ${section.rows.length} more.` : ` Here are the first ${section.rows.length}.`
    : "";
  return `I found ${found}${across}.${partial}`;
}

export function describeWorkspaceAnalytics(result: WorkspaceAnalyticsResult): string {
  const total = result.points.reduce((sum, { value }) => sum + value, 0);
  if (total === 0) return `**${result.title}:** nothing recorded here yet.`;
  const daily = result.points.every(({ id }) => /^\d{4}-\d{2}-\d{2}$/.test(id));
  const top = result.points.reduce((best, point) => (point.value > best.value ? point : best));
  if (result.title === "Workspace overview") {
    return `Here is where things stand: ${joinWords(result.points.map(({ label, value }) => `**${formatNumber.format(value)}** ${label.charAt(0).toLowerCase()}${label.slice(1)}`))}.`;
  }
  const completion = result.completionRatePercent === undefined ? "" : ` Completion is at **${result.completionRatePercent}%**.`;
  if (daily) {
    return `**${formatNumber.format(total)}** over ${result.points.length} days, with the most on ${top.label} (**${formatNumber.format(top.value)}**).${completion}`;
  }
  return `**${formatNumber.format(total)}** in total. The largest group is **${top.label}** with ${formatNumber.format(top.value)}.${completion}`;
}
