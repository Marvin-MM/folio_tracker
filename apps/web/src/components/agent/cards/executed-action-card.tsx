"use client";

import Link from "next/link";
import { formatInTimeZone } from "date-fns-tz";
import {
  Archive,
  ArrowUpRight,
  Bell,
  BookOpenCheck,
  CalendarCheck2,
  Check,
  CheckCircle2,
  CheckSquare,
  Clock,
  FileText,
  FolderKanban,
  Layers,
  Loader2,
  Lock,
  Minus,
  Plus,
  Repeat2,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import type {
  AgentProposalPayload,
  HabitCheckInEntry,
  WorkspaceBundleChange,
} from "@repo/contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ClientProposalRuntimeState } from "../use-agent-chat";

export interface ExecutedActionCardProps {
  readonly proposalId: string;
  readonly summary: string;
  readonly payload: AgentProposalPayload;
  readonly timezone: string;
  readonly state: ClientProposalRuntimeState;
  readonly onUndo: (actionLogId: string) => void;
}

function formatStamp(ms: number | null | undefined, tz: string, fmt = "EEE, MMM d · HH:mm"): string | null {
  if (!ms) return null;
  try {
    return formatInTimeZone(ms, tz, fmt);
  } catch {
    return formatInTimeZone(ms, "UTC", fmt);
  }
}

function HabitStatusBadge({ entry, timezone }: { entry: Pick<HabitCheckInEntry, "status" | "remindAtUtcMs">; timezone: string }) {
  switch (entry.status) {
    case "done":
      return (
        <span className="inline-flex items-center gap-1 rounded border border-done/40 bg-done/12 px-2 py-0.5 text-[11px] font-medium text-done">
          <Check className="size-3 shrink-0" aria-hidden="true" />
          Done
        </span>
      );
    case "missed":
      return (
        <span className="inline-flex items-center gap-1 rounded border border-overdue/40 bg-overdue/12 px-2 py-0.5 text-[11px] font-medium text-overdue">
          <X className="size-3 shrink-0" aria-hidden="true" />
          Missed
        </span>
      );
    case "skipped":
      return (
        <span className="inline-flex items-center gap-1 rounded border border-border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
          <Minus className="size-3 shrink-0" aria-hidden="true" />
          Skipped
        </span>
      );
    case "remind_later": {
      const time = formatStamp(entry.remindAtUtcMs, timezone, "HH:mm") ?? "20:00";
      return (
        <span className="mono-tabular inline-flex items-center gap-1 rounded border border-reminder/40 bg-reminder/12 px-2 py-0.5 text-[11px] font-medium text-reminder">
          <Clock className="size-3 shrink-0" aria-hidden="true" />
          Remind at {time}
        </span>
      );
    }
  }
}

function bundleChangeTitle(change: WorkspaceBundleChange): string {
  switch (change.kind) {
    case "project.create": return `Created project · ${change.name}`;
    case "project.update": return `Updated project · ${change.projectName}`;
    case "task.create": return `Created task · ${change.title}`;
    case "task.update": return `Updated task · ${change.taskTitle}`;
    case "note.create": return `Created note · ${change.title}`;
    case "note.update": return `Updated note · ${change.noteTitle}`;
    case "reminder.schedule": return `Scheduled ${change.targetType} reminder · ${change.targetTitle}`;
    case "reminder.reschedule": return `Rescheduled ${change.targetType} reminder · ${change.targetTitle}`;
    case "reminder.cancel": return `Cancelled ${change.targetType} reminder · ${change.targetTitle}`;
    case "habit.create": return `Created habit · ${change.title}`;
    case "habit.update": return `Updated habit · ${change.habitTitle}`;
    case "habit.check_in": return `Logged ${change.entries.length} habit ${change.entries.length === 1 ? "check-in" : "check-ins"} · ${change.dateKey}`;
    case "operation.create_draft": return `Drafted private Operation · ${change.title}`;
    case "operation.revise_draft": return `Revised Operation · ${change.operationTitle}`;
  }
}

function bundleChangeMeta(change: WorkspaceBundleChange, timezone: string): string[] {
  return [
    "projectName" in change && change.kind !== "project.update" && change.projectName ? `Project · ${change.projectName}` : null,
    "linkedProjectName" in change && change.linkedProjectName ? `Project · ${change.linkedProjectName}` : null,
    "assigneeName" in change && change.assigneeName ? `Assignee · ${change.assigneeName}` : null,
    "status" in change && change.status ? `Status · ${change.status.replace("_", " ")}` : null,
    "priority" in change && change.priority && change.priority !== "none" ? `Priority · ${change.priority}` : null,
    "cadenceType" in change && change.cadenceType ? `Cadence · ${change.cadenceType.replace("_", " ")}` : null,
    "dueAtUtcMs" in change && change.dueAtUtcMs ? `Due · ${formatStamp(change.dueAtUtcMs, timezone)}` : null,
    "remindAtUtcMs" in change && change.remindAtUtcMs ? `Reminder · ${formatStamp(change.remindAtUtcMs, timezone)}` : null,
    change.kind === "habit.check_in" ? change.entries.map((e) => `${e.habitTitle ?? "Habit"}: ${e.status}`).join(", ") : null,
    change.kind === "operation.create_draft" ? `${change.steps.length} steps · Private Draft` : null,
  ].filter((item): item is string => Boolean(item));
}

function categoryMeta(payload: AgentProposalPayload): {
  label: string;
  icon: typeof CheckSquare;
  badgeText?: string;
} {
  switch (payload.proposalType) {
    case "habit.check_in":
    case "habit.log":
      return { label: "Habits Logged", icon: CalendarCheck2, badgeText: payload.dateKey };
    case "habit.create":
      return { label: "Habit Created", icon: CalendarCheck2 };
    case "habit.update":
      return { label: "Habit Updated", icon: CalendarCheck2 };
    case "habit.month_rollover":
      return { label: "Habit Rollover", icon: Repeat2, badgeText: `${payload.sourceYearMonth} → ${payload.targetYearMonth}` };
    case "operation.create_draft":
    case "operation.revise_draft":
      return { label: "Operation Draft", icon: BookOpenCheck, badgeText: "Private Draft" };
    case "note.create":
    case "note.update":
      return { label: payload.proposalType === "note.create" ? "Note Saved" : "Note Updated", icon: FileText };
    case "project.create":
    case "project.update":
      return { label: payload.proposalType === "project.create" ? "Project Created" : "Project Updated", icon: FolderKanban };
    case "reminder.schedule":
      return { label: "Reminder Scheduled", icon: Bell };
    case "reminder.reschedule":
      return { label: "Reminder Rescheduled", icon: Bell };
    case "reminder.cancel":
      return { label: "Reminder Cancelled", icon: Bell };
    case "workspace.bundle":
      return { label: "Workspace Plan", icon: Layers, badgeText: `${payload.changes.length} changes` };
    case "task.actions":
    case "task.create":
    case "task.update":
      return { label: "Tasks Updated", icon: CheckSquare };
  }
}

export function ExecutedActionCard({
  proposalId,
  summary,
  payload,
  timezone,
  state,
  onUndo,
}: ExecutedActionCardProps) {
  const isUndone = state.status === "undone";
  const isUndoing = state.status === "undoing";
  const meta = categoryMeta(payload);
  const Icon = meta.icon;

  return (
    <article
      data-testid={`executed-card-${proposalId}`}
      aria-label={meta.label}
      className={cn(
        "min-w-0 space-y-2.5 rounded-lg border bg-card p-3 text-xs [overflow-wrap:anywhere]",
        isUndone ? "border-border opacity-80" : "border-done/30"
      )}
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Icon
            className={cn("size-3.5 shrink-0", isUndone ? "text-muted-foreground" : "text-done")}
            aria-hidden="true"
          />
          <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
            {meta.label}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {meta.badgeText ? (
            <span className="mono-tabular rounded border border-border bg-background px-1.5 py-0.5 text-[10px] text-muted-foreground">
              {meta.badgeText}
            </span>
          ) : null}
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium",
              isUndone
                ? "border border-border bg-muted text-muted-foreground"
                : "border border-done/35 bg-done/12 text-done"
            )}
          >
            {isUndone ? (
              <RotateCcw className="size-2.5" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="size-2.5" aria-hidden="true" />
            )}
            {isUndone ? "Undone" : state.automatic ? "Auto-applied" : "Applied"}
          </span>
        </div>
      </div>

      {/* Body tailored per executed action */}
      {payload.proposalType === "habit.check_in" ? (
        <ul className="divide-y divide-border rounded-md border border-border bg-background">
          {payload.entries.map((entry) => (
            <li key={entry.habitId} className="space-y-1 px-2.5 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-foreground">{entry.habitTitle}</span>
                <HabitStatusBadge entry={entry} timezone={payload.timezone || timezone} />
              </div>
              {entry.note ? (
                <p className="text-[11px] text-muted-foreground">“{entry.note}”</p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {payload.proposalType === "habit.log" ? (
        <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-2">
          <span className="font-medium text-foreground">{summary}</span>
          <HabitStatusBadge entry={{ status: payload.status }} timezone={timezone} />
        </div>
      ) : null}

      {payload.proposalType === "task.actions" ? (
        <ul className="divide-y divide-border rounded-md border border-border bg-background">
          {payload.actions
            .filter((action) => action.selected !== false && (action.includeTask !== false || action.note))
            .map((action) => {
              const zone = action.timezone || timezone;
              const due = formatStamp(action.dueAtUtcMs, zone);
              const rem = formatStamp(action.remindAtUtcMs, zone);
              const noteRem = formatStamp(action.note?.remindAtUtcMs, zone);
              return (
                <li key={action.id} className="space-y-1 px-2.5 py-2">
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-medium text-foreground">
                      {action.includeTask === false && action.note ? action.note.title : action.title}
                    </span>
                    <Badge variant="outline" className="h-4 shrink-0 px-1.5 text-[10px] capitalize">
                      {action.includeTask === false ? "note" : action.kind.replace("_", " ")}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground">
                    {action.projectName ? <span>Project · {action.projectName}</span> : null}
                    {action.assigneeName ? <span>Assignee · {action.assigneeName}</span> : null}
                    {action.priority && action.priority !== "none" ? (
                      <span className="capitalize">Priority · {action.priority}</span>
                    ) : null}
                    {due ? <span className="mono-tabular">Due · {due}</span> : null}
                    {rem ? <span className="mono-tabular text-reminder">Remind · {rem}</span> : null}
                  </div>
                  {action.includeTask !== false && action.note ? (
                    <p className="border-l-2 border-border pl-2 text-[11px] text-muted-foreground">
                      Note · {action.note.title}
                      {noteRem ? ` (Remind ${noteRem})` : ""}
                    </p>
                  ) : null}
                </li>
              );
            })}
        </ul>
      ) : null}

      {payload.proposalType === "task.create" ? (
        <div className="space-y-1 rounded-md border border-border bg-background px-2.5 py-2">
          <p className="font-medium text-foreground">{payload.title}</p>
          {payload.dueAtUtcMs ? (
            <p className="mono-tabular text-[11px] text-muted-foreground">
              Due · {formatStamp(payload.dueAtUtcMs, timezone)}
            </p>
          ) : null}
        </div>
      ) : null}

      {payload.proposalType === "task.update" ? (
        <div className="rounded-md border border-border bg-background px-2.5 py-2">
          <p className="font-medium text-foreground">{payload.title ?? summary}</p>
          {payload.status ? (
            <p className="text-[11px] capitalize text-muted-foreground">
              Status · {payload.status.replace("_", " ")}
            </p>
          ) : null}
        </div>
      ) : null}

      {payload.proposalType === "note.create" ? (
        <div className="space-y-1.5 rounded-md border border-border bg-background px-2.5 py-2">
          <p className="font-medium text-foreground">{payload.title}</p>
          {payload.projectName ? (
            <p className="text-[11px] text-muted-foreground">Project · {payload.projectName}</p>
          ) : null}
          {payload.content ? (
            <p className="line-clamp-3 whitespace-pre-wrap text-[11px] text-muted-foreground">
              {payload.content}
            </p>
          ) : null}
          {(payload.tags.length > 0 || payload.remindAtUtcMs) ? (
            <div className="flex flex-wrap items-center gap-1">
              {payload.tags.map((tag) => (
                <Badge key={tag} variant="outline" className="h-4 px-1.5 text-[10px] font-normal">
                  #{tag}
                </Badge>
              ))}
              {payload.remindAtUtcMs ? (
                <span className="mono-tabular inline-flex items-center gap-1 rounded border border-reminder/35 bg-reminder/10 px-1.5 py-0.5 text-[10px] text-reminder">
                  <Bell className="size-2.5" aria-hidden="true" />
                  {formatStamp(payload.remindAtUtcMs, payload.timezone || timezone)}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}

      {payload.proposalType === "note.update" ? (
        <div className="space-y-1 rounded-md border border-border bg-background px-2.5 py-2">
          <p className="font-medium text-foreground">{payload.title ?? payload.noteTitle ?? "Note updated"}</p>
          {payload.append ? (
            <p className="line-clamp-3 whitespace-pre-wrap text-[11px] text-muted-foreground">
              Appended: {payload.append}
            </p>
          ) : null}
          {payload.content !== undefined ? (
            <p className="line-clamp-3 whitespace-pre-wrap text-[11px] text-muted-foreground">
              {payload.content || "Cleared note content"}
            </p>
          ) : null}
        </div>
      ) : null}

      {payload.proposalType === "project.create" || payload.proposalType === "project.update" ? (
        <div className="space-y-1 rounded-md border border-border bg-background px-2.5 py-2">
          <p className="font-medium text-foreground">
            {payload.proposalType === "project.create" ? payload.name : (payload.name ?? payload.projectName)}
          </p>
          {payload.description ? (
            <p className="text-[11px] text-muted-foreground">{payload.description}</p>
          ) : null}
        </div>
      ) : null}

      {payload.proposalType === "reminder.schedule" || payload.proposalType === "reminder.reschedule" ? (
        <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-2">
          <span className="font-medium text-foreground">{payload.targetTitle ?? summary}</span>
          <span className="mono-tabular text-[11px] text-reminder">
            {formatStamp(payload.remindAtUtcMs, payload.timezone || timezone)}
          </span>
        </div>
      ) : null}

      {payload.proposalType === "reminder.cancel" ? (
        <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-2">
          <span className="font-medium text-foreground">{payload.targetTitle}</span>
          <span className="text-[11px] text-muted-foreground">Cancelled</span>
        </div>
      ) : null}

      {payload.proposalType === "habit.create" || payload.proposalType === "habit.update" ? (
        <div className="space-y-1 rounded-md border border-border bg-background px-2.5 py-2">
          <p className="font-medium text-foreground">
            {payload.proposalType === "habit.create" ? payload.title : (payload.title ?? payload.habitTitle)}
          </p>
          <div className="flex flex-wrap gap-x-2.5 gap-y-0.5 text-[11px] text-muted-foreground">
            {payload.cadenceType ? <span className="capitalize">Cadence · {payload.cadenceType.replace("_", " ")}</span> : null}
            {payload.preferredTime ? <span className="mono-tabular">Time · {payload.preferredTime}</span> : null}
            {payload.linkedProjectName ? <span>Project · {payload.linkedProjectName}</span> : null}
          </div>
        </div>
      ) : null}

      {payload.proposalType === "habit.month_rollover" ? (
        <div className="space-y-2 rounded-md border border-border bg-background p-2.5">
          {payload.keep.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mr-1">
                Kept ({payload.keep.length}):
              </span>
              {payload.keep.map((item) => (
                <Badge key={item.habitId} variant="outline" className="h-5 gap-1 border-done/30 bg-done/10 px-1.5 text-[10px] font-normal">
                  <Check className="size-2.5 text-done" aria-hidden="true" />
                  {item.title}
                </Badge>
              ))}
            </div>
          ) : null}
          {payload.add.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mr-1">
                Added ({payload.add.length}):
              </span>
              {payload.add.map((item, idx) => (
                <Badge key={`${item.title}-${idx}`} variant="outline" className="h-5 gap-1 border-collab/35 bg-collab/10 px-1.5 text-[10px] font-normal">
                  <Plus className="size-2.5 text-collab" aria-hidden="true" />
                  {item.title}
                </Badge>
              ))}
            </div>
          ) : null}
          {payload.archive.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mr-1">
                Archived ({payload.archive.length}):
              </span>
              {payload.archive.map((item) => (
                <Badge key={item.habitId} variant="outline" className="h-5 gap-1 bg-muted px-1.5 text-[10px] font-normal text-muted-foreground">
                  <Archive className="size-2.5" aria-hidden="true" />
                  {item.title}
                </Badge>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {payload.proposalType === "operation.create_draft" ? (
        <div className="space-y-2 rounded-md border border-border bg-background p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <p className="font-semibold text-foreground">{payload.title}</p>
            <div className="flex items-center gap-1">
              <Badge variant="outline" className="h-4 px-1.5 text-[10px] capitalize">
                {payload.domain}
              </Badge>
              <Badge variant="outline" className="h-4 gap-0.5 border-reminder/40 bg-reminder/10 px-1.5 text-[10px] text-reminder">
                <Lock className="size-2.5" aria-hidden="true" />
                Draft
              </Badge>
            </div>
          </div>
          <p className="text-[11px] text-muted-foreground">
            {payload.steps.length} {payload.steps.length === 1 ? "step" : "steps"}
            {payload.variables.length > 0 ? ` · ${payload.variables.length} variables` : ""}
          </p>
          {payload.secretScanFindings.length > 0 ? (
            <div className="flex items-center gap-1.5 text-[11px] text-overdue">
              <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
              <span>
                {payload.secretScanFindings.length} secret advisor{payload.secretScanFindings.length === 1 ? "y" : "ies"} — review before publishing.
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-1.5 text-[11px] text-done">
              <ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Secret Scanner passed · saved strictly as a private draft</span>
            </div>
          )}
          <p className="text-[11px] text-muted-foreground">
            Navigate to the Operation Builder whenever you&rsquo;re ready to review and publish it.
          </p>
        </div>
      ) : null}

      {payload.proposalType === "operation.revise_draft" ? (
        <div className="space-y-1.5 rounded-md border border-border bg-background p-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold text-foreground">{payload.operationTitle}</p>
            <Badge variant="outline" className="h-4 gap-0.5 border-reminder/40 bg-reminder/10 px-1.5 text-[10px] text-reminder">
              <Lock className="size-2.5" aria-hidden="true" />
              {payload.saveAsCopy ? "Draft Copy" : "Private Draft"}
            </Badge>
          </div>
          <p className="text-[11px] text-muted-foreground">
            {[
              payload.metadata?.title ? `Renamed to "${payload.metadata.title}"` : null,
              payload.changes.length > 0 ? `Applied ${payload.changes.length} step ${payload.changes.length === 1 ? "revision" : "revisions"}` : null,
              !payload.metadata?.title && payload.changes.length === 0 ? "Updated operation metadata" : null,
            ].filter(Boolean).join(" · ")}. Review and publish in Builder.
          </p>
        </div>
      ) : null}

      {payload.proposalType === "workspace.bundle" ? (
        <ul className="divide-y divide-border rounded-md border border-border bg-background">
          {payload.changes.map((change) => {
            const details = bundleChangeMeta(change, payload.timezone || timezone);
            return (
              <li key={change.id} className="space-y-0.5 px-2.5 py-2">
                <p className="font-medium text-foreground">{bundleChangeTitle(change)}</p>
                {details.length > 0 ? (
                  <p className="text-[11px] text-muted-foreground">{details.join(" · ")}</p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {/* Footer: Deep Link + 1-Click Undo */}
      <div className="space-y-1.5 border-t border-border pt-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground">
            {isUndone
              ? state.summary ?? "Previous state restored."
              : state.summary ?? summary}
          </span>
          {!isUndone ? (
            <div className="flex items-center gap-1.5">
              {state.createdEntityUrl ? (
                <Button
                  asChild
                  size="sm"
                  variant="outline"
                  className="h-8 gap-1 px-2 text-[11px] md:h-7"
                >
                  <Link href={state.createdEntityUrl}>
                    {state.createdEntityUrl.startsWith("/app/operations/")
                      ? "Open Draft in Builder"
                      : "Open project"}
                    <ArrowUpRight className="size-3" aria-hidden="true" />
                  </Link>
                </Button>
              ) : null}
              {state.actionLogId ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={isUndoing}
                  onClick={() => onUndo(state.actionLogId!)}
                  className="h-8 gap-1 border-border bg-background px-2 text-[11px] text-foreground md:h-7"
                >
                  {isUndoing ? (
                    <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                  ) : (
                    <RotateCcw className="size-3" aria-hidden="true" />
                  )}
                  Undo
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
        {state.error ? (
          <p className="text-[11px] text-overdue">{state.error}</p>
        ) : null}
      </div>
    </article>
  );
}
