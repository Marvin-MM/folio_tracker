"use client";

import { memo } from "react";
import dynamic from "next/dynamic";
import type { UIMessage } from "ai";
import { Check, Loader2, X } from "lucide-react";
import {
  HabitAnalyticsRangeResultSchema,
  SandboxedUiResultSchema,
  ScopeGuardNoticeSchema,
  StreamedSandboxedUiSchema,
  StreamedVisualReportSchema,
  VisualReportResultSchema,
  WorkspaceAnalyticsResultSchema,
  WorkspaceBundleCorrectionSchema,
  WorkspaceReadResultSchema,
} from "@repo/contracts";
import { Button } from "@/components/ui/button";
import { ChatMarkdown } from "./chat-markdown";
import { habitRangeToVisualReport } from "./habit-range-visual";
import { ProposalPart, readProposal, type ProposalActions } from "./proposal-part";
import type { ClientProposalRuntimeState } from "./use-agent-chat";
import { WorkspaceReadView } from "./workspace-read-view";

const WorkspaceAnalyticsCard = dynamic(
  () => import("./cards/workspace-analytics-card").then((mod) => mod.WorkspaceAnalyticsCard),
  { ssr: false },
);
const VisualReportCard = dynamic(
  () => import("./cards/visual-report-card").then((mod) => mod.VisualReportCard),
  { ssr: false },
);
const StreamedWidget = dynamic(
  () => import("./cards/sandboxed-intelligent-widget").then((mod) => mod.StreamedWidget),
  { ssr: false },
);

export type MessagePart = Record<string, unknown> & { readonly type: string };

/** What Panda is doing / what it looked at, in product language (never internal names). */
const ACTIVITY: Record<string, { readonly active: string; readonly done?: string }> = {
  ui_snapshot: { active: "Reading the page", done: "this page" },
  ui_query: { active: "Checking page options", done: "this page" },
  ui_act: { active: "Updating the page", done: "this page" },
  getWorkspaceSnapshot: { active: "Reading your workspace overview", done: "workspace overview" },
  getWorkspaceAnalytics: { active: "Working out the numbers", done: "workspace numbers" },
  getHabitAnalyticsRange: { active: "Going through your habit history", done: "habit history" },
  readWorkspace: { active: "Reading your workspace", done: "workspace records" },
  readNote: { active: "Reading the note", done: "the note" },
  getTasks: { active: "Checking your tasks", done: "tasks" },
  findWritableProjects: { active: "Finding the project", done: "projects" },
  findWritableTasks: { active: "Finding the task", done: "tasks" },
  findWritableNotes: { active: "Finding the note", done: "notes" },
  findWritableHabits: { active: "Finding the habit", done: "habits" },
  findWritableReminders: { active: "Finding the reminder", done: "reminders" },
  findAssignableMembers: { active: "Finding the assignee", done: "project members" },
  resolveLocalTimes: { active: "Working out dates and times" },
  getHabitsForDate: { active: "Loading today's habits", done: "today's habits" },
  getHabitMonthSummary: { active: "Reading this month's habits", done: "monthly habits" },
  getHabitCircleStatus: { active: "Checking your Habit Circle", done: "Habit Circle" },
  listOperationRuns: { active: "Checking Operation runs", done: "Operation runs" },
  semanticSearchWorkspace: { active: "Searching notes and Operations", done: "notes and Operations" },
  getOperationDetails: { active: "Reading the Operation", done: "the Operation" },
  findOwnedOperations: { active: "Finding the Operation", done: "Operations" },
  researchOperationTopic: { active: "Researching on the web", done: "web sources" },
  proposeTaskActions: { active: "Preparing task changes" },
  proposeNoteCreate: { active: "Writing the note" },
  proposeNoteUpdate: { active: "Updating the note" },
  proposeProjectChange: { active: "Preparing the project change" },
  proposeWorkspaceBundle: { active: "Putting the plan together" },
  proposeOperationRevision: { active: "Revising the Operation draft" },
  proposeHabitChange: { active: "Preparing the habit change" },
  proposeReminderChange: { active: "Preparing the reminder" },
  proposeHabitCheckIn: { active: "Preparing your check-in" },
  proposeHabitMonthRollover: { active: "Planning next month's habits" },
  proposeOperationDraft: { active: "Drafting the Operation" },
};

const toolName = (part: MessagePart) => part.type.slice("tool-".length);

type Segment =
  | { readonly kind: "activity"; readonly key: string; readonly parts: MessagePart[] }
  | { readonly kind: "part"; readonly key: string; readonly part: MessagePart };

/** Finished reads that draw something themselves, and proposals, are content; every other tool part is activity. */
function isContent(part: MessagePart): boolean {
  if (!part.type.startsWith("tool-")) return true;
  if (part.state !== "output-available") return false;
  const name = toolName(part);
  if (["readWorkspace", "getWorkspaceAnalytics", "getHabitAnalyticsRange", "render_workspace_visual", "renderVisualReport", "generate_sandboxed_ui"].includes(name)) return true;
  return name.startsWith("propose") && (readProposal(part.output) !== null || WorkspaceBundleCorrectionSchema.safeParse(part.output).success);
}

const LOOKUP_VIEWS = new Set(["tool-readWorkspace", "tool-getWorkspaceAnalytics", "tool-getHabitAnalyticsRange"]);
const WRITTEN_ROWS = /^\s*(?:[-*+]|\d{1,3}[.)])\s+\S.*\n+\s*(?:[-*+]|\d{1,3}[.)])\s+\S|^\s*\|.*\|\s*\n\s*\|?\s*:?-+/m;

/**
 * A lookup draws itself only until Panda presents the same facts its own way.
 * After that its chart or rows would be shown twice, so it folds into the
 * activity line: any lookup before a visual, and record lists before a written list.
 */
function isRetold(part: MessagePart, later: readonly MessagePart[]): boolean {
  if (!LOOKUP_VIEWS.has(part.type)) return false;
  return later.some((next) => {
    if (next.type === "data-visual-report") return ((next.data as { blocks?: unknown[] } | undefined)?.blocks?.length ?? 0) > 0;
    if (next.type === "data-sandboxed-ui") return (next.data as { status?: unknown } | undefined)?.status !== "blocked";
    return part.type === "tool-readWorkspace" && next.type === "text" && WRITTEN_ROWS.test(String(next.text ?? ""));
  });
}

export function toSegments(parts: readonly MessagePart[]): Segment[] {
  const segments: Segment[] = [];
  parts.forEach((part, index) => {
    if (part.type === "step-start") return;
    if (isContent(part) && !isRetold(part, parts.slice(index + 1))) {
      segments.push({ kind: "part", key: String(index), part });
      return;
    }
    const previous = segments.at(-1);
    if (previous?.kind === "activity") previous.parts.push(part);
    else segments.push({ kind: "activity", key: String(index), parts: [part] });
  });
  return segments;
}

/** One quiet line for everything Panda looked at, instead of a chip per lookup. */
function ActivityLine({ parts, live }: { readonly parts: readonly MessagePart[]; readonly live: boolean }) {
  const running = live ? parts.findLast((part) => part.state !== "output-available" && part.state !== "output-error") : undefined;
  if (running) {
    return (
      <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground" role="status">
        <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden="true" />
        {ACTIVITY[toolName(running)]?.active ?? "Checking your workspace"}…
      </p>
    );
  }
  const seen = [...new Set(parts.filter((part) => part.state === "output-available").flatMap((part) => ACTIVITY[toolName(part)]?.done ?? []))];
  const unfinished = parts.some((part) => part.state !== "output-available");
  // A lookup that failed and was then followed by a successful one is not worth mentioning.
  if (seen.length === 0 && !unfinished) return null;
  return (
    <p className="flex items-start gap-1.5 text-[11px] leading-4 text-muted-foreground">
      {seen.length > 0
        ? <Check className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
        : <X className="mt-0.5 size-3 shrink-0" aria-hidden="true" />}
      <span>{seen.length > 0 ? `Checked ${seen.slice(0, 4).join(", ")}${seen.length > 4 ? ` and ${seen.length - 4} more` : ""}` : "A step didn’t finish"}</span>
    </p>
  );
}

interface PartViewProps {
  readonly part: MessagePart;
  readonly live: boolean;
  readonly writing: boolean;
  readonly interactive: boolean;
  readonly onPrompt: (text: string) => void;
}

function signature(part: MessagePart): string {
  if (part.type === "text") return String(part.text ?? "");
  // A finished tool result never changes, and can be large.
  if (part.type.startsWith("tool-")) return `${String(part.toolCallId ?? "")}:${String(part.state ?? "")}`;
  return JSON.stringify(part.data) ?? "";
}

const PartView = memo(function PartView({ part, writing, interactive, onPrompt }: PartViewProps) {
  const { type } = part;
  if (type === "text") {
    const text = typeof part.text === "string" ? part.text : "";
    return text.trim() ? <ChatMarkdown content={text} streaming={writing} /> : null;
  }
  const payload = type.startsWith("tool-") ? part.output : part.data;
  switch (type) {
    case "data-workspace-read":
    case "tool-readWorkspace": {
      const result = WorkspaceReadResultSchema.safeParse(payload);
      return result.success ? <WorkspaceReadView result={result.data} /> : null;
    }
    case "data-workspace-analytics":
    case "tool-getWorkspaceAnalytics": {
      const result = WorkspaceAnalyticsResultSchema.safeParse(payload);
      return result.success ? <WorkspaceAnalyticsCard result={result.data} /> : null;
    }
    case "tool-getHabitAnalyticsRange": {
      const result = HabitAnalyticsRangeResultSchema.safeParse(payload);
      return result.success ? <VisualReportCard report={habitRangeToVisualReport(result.data)} /> : null;
    }
    case "data-visual-report": {
      const result = StreamedVisualReportSchema.safeParse(payload);
      if (!result.success) return null;
      // A stopped reply leaves a half-drawn visual behind: keep what is there, drop the placeholder.
      const report = writing || result.data.status === "complete" ? result.data : { ...result.data, status: "complete" as const };
      return report.status === "streaming" || report.blocks.length > 0 ? <VisualReportCard report={report} /> : null;
    }
    case "tool-render_workspace_visual":
    case "tool-renderVisualReport": {
      const result = VisualReportResultSchema.safeParse(payload);
      return result.success ? <VisualReportCard report={result.data} /> : null;
    }
    case "data-sandboxed-ui": {
      const result = StreamedSandboxedUiSchema.safeParse(payload);
      if (!result.success) return null;
      const widget = result.data.status === "streaming" && !writing
        ? { kind: result.data.kind, status: "blocked" as const, title: result.data.title, message: "This view was stopped before it finished. Ask Panda to build it again." }
        : result.data;
      return <StreamedWidget widget={widget} disabled={!interactive} onSendPrompt={onPrompt} />;
    }
    case "tool-generate_sandboxed_ui": {
      const result = SandboxedUiResultSchema.safeParse(payload);
      return result.success ? <StreamedWidget widget={{ ...result.data, status: "complete" }} disabled={!interactive} onSendPrompt={onPrompt} /> : null;
    }
    case "data-scope-guard": {
      const notice = ScopeGuardNoticeSchema.safeParse(payload);
      if (!notice.success || notice.data.suggestions.length === 0) return null;
      return (
        <div data-testid="scope-guard-suggestions" className="flex flex-wrap gap-1.5">
          {notice.data.suggestions.map((suggestion) => (
            <Button
              key={suggestion.label}
              type="button"
              size="sm"
              variant="outline"
              className="h-8 rounded-full px-3 text-[11px] md:h-7"
              disabled={!interactive}
              onClick={() => onPrompt(suggestion.prompt)}
            >
              {suggestion.label}
            </Button>
          ))}
        </div>
      );
    }
    default:
      return null;
  }
}, (previous, next) =>
  previous.writing === next.writing && previous.interactive === next.interactive && previous.onPrompt === next.onPrompt &&
  previous.part.type === next.part.type && signature(previous.part) === signature(next.part));

const AWAITING_REVIEW = /\b(?:ready (?:for|to)(?: your)? (?:review|approv\w+|appl\w+)|(?:waiting|waits|awaiting|pending)(?: for)?(?: your)? (?:review|approval)|once you approve|approve (?:it|them|this|the)|(?:please )?review (?:it|them|this|and approve))\b/i;

export interface AssistantMessageProps {
  readonly message: UIMessage;
  /** This message is still being written. */
  readonly live: boolean;
  /** Suggestions and widgets can start a new prompt (idle, and for suggestions only on the latest reply). */
  readonly interactive: boolean;
  readonly latest: boolean;
  readonly timezone: string;
  readonly proposalStates: Readonly<Record<string, ClientProposalRuntimeState>>;
  readonly proposalActions: ProposalActions;
  readonly onPrompt: (text: string) => void;
}

export const AssistantMessage = memo(function AssistantMessage({
  message, live, interactive, latest, timezone, proposalStates, proposalActions, onPrompt,
}: AssistantMessageProps) {
  const segments = toSegments(message.parts as unknown as MessagePart[]);
  const lastKey = segments.at(-1)?.key;
  const settledAt = segments.findIndex((segment) => {
    const proposal = segment.kind === "part" && segment.part.type.startsWith("tool-propose") ? readProposal(segment.part.output) : null;
    if (proposal?.status !== "pending") return false;
    const status = proposalStates[proposal.proposalId]?.status ?? "pending";
    return status !== "pending" && status !== "executing";
  });
  return (
    <div className="flex flex-col gap-3" data-live={live || undefined}>
      {segments.map((segment, index) => {
        if (segment.kind === "activity") return <ActivityLine key={segment.key} parts={segment.parts} live={live} />;
        const { part, key } = segment;
        if (part.type.startsWith("tool-propose")) {
          const correction = part.type === "tool-proposeWorkspaceBundle" ? WorkspaceBundleCorrectionSchema.safeParse(part.output) : null;
          if (correction?.success) {
            // Superseded by a later attempt, or still being retried.
            const retried = segments.some((later) => Number(later.key) > Number(key) && later.kind === "part" && later.part.type === part.type);
            return retried || live ? null : (
              <p key={key} className="text-[13px] leading-[1.65] text-muted-foreground">
                Panda couldn&rsquo;t prepare the complete plan. {correction.data.message} No changes were made.
              </p>
            );
          }
          return <ProposalPart key={key} output={part.output} states={proposalStates} timezone={timezone} actions={proposalActions} />;
        }
        // "Ready for your review" stops being true the moment the change is applied, undone, or dismissed.
        if (part.type === "text" && settledAt >= 0 && index > settledAt && AWAITING_REVIEW.test(String(part.text ?? "")) && String(part.text).length < 280) return null;
        return (
          <PartView
            key={key}
            part={part}
            live={live}
            writing={live && key === lastKey}
            interactive={interactive && (latest || part.type !== "data-scope-guard")}
            onPrompt={onPrompt}
          />
        );
      })}
    </div>
  );
});

/** True while words, a visual, or a labelled lookup are visibly arriving, so no extra "Thinking…" is needed. */
export function isVisiblyWorking(message: UIMessage | undefined): boolean {
  if (message?.role !== "assistant") return false;
  const last = toSegments(message.parts as unknown as MessagePart[]).at(-1);
  if (!last) return false;
  if (last.kind === "activity") return last.parts.some((part) => part.state !== "output-available" && part.state !== "output-error");
  if (last.part.type === "text") return last.part.state === "streaming" && String(last.part.text ?? "").trim().length > 0;
  return last.part.type.startsWith("data-") && (last.part.data as { status?: unknown } | undefined)?.status === "streaming";
}

export function hasVisibleAssistantContent(message: UIMessage): boolean {
  return (message.parts as unknown as MessagePart[]).some((part) => {
    if (part.type === "text") return typeof part.text === "string" && part.text.trim().length > 0;
    if (part.type.startsWith("data-")) return part.type !== "data-status" && part.type !== "data-live-read";
    return part.type.startsWith("tool-") && part.state === "output-available" && part.output !== undefined;
  });
}
