"use client";

import { useMemo, useState, useTransition, type KeyboardEvent } from "react";
import { formatInTimeZone } from "date-fns-tz";
import {
  Bell,
  CheckSquare,
  Clock,
  CornerDownLeft,
  FileText,
  Loader2,
  RotateCcw,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { createNoteAction } from "@/actions/notes";
import { createTaskAction } from "@/actions/tasks";
import { AgentInput } from "@/components/ui-agent";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useInvalidateWorkspace } from "@/hooks/use-workspace-queries";
import {
  parseQuickCapture,
  type CaptureEntityKind,
} from "@/lib/natural-language-capture";
import { cn } from "@/lib/utils";
import type { TaskPriority } from "@repo/db/schema";

interface QuickCaptureDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  timezone: string;
}

export function QuickCaptureDialog({
  open,
  onOpenChange,
  timezone,
}: QuickCaptureDialogProps) {
  const [rawInput, setRawInput] = useState("");
  const [defaultKind, setDefaultKind] = useState<CaptureEntityKind>("task");
  const [priority, setPriority] = useState<TaskPriority>("none");
  const [tagsText, setTagsText] = useState("");
  const [ignoreDetectedDate, setIgnoreDetectedDate] = useState(false);
  const invalidate = useInvalidateWorkspace();
  const [isPending, startTransition] = useTransition();

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      setRawInput("");
      setPriority("none");
      setTagsText("");
      setIgnoreDetectedDate(false);
    }
    onOpenChange(nextOpen);
  };

  const parsed = useMemo(
    () => parseQuickCapture(rawInput, timezone, { defaultKind }),
    [rawInput, timezone, defaultKind]
  );

  const effectiveRemindAt = ignoreDetectedDate ? null : parsed.remindAtUtcMs;
  const effectiveTitle = ignoreDetectedDate
    ? parsed.bodyText.trim()
    : parsed.cleanTitle;

  const formattedReminder = useMemo(() => {
    if (!effectiveRemindAt) return null;
    try {
      return formatInTimeZone(
        effectiveRemindAt,
        timezone,
        "EEE, MMM d · HH:mm"
      );
    } catch {
      return formatInTimeZone(effectiveRemindAt, "UTC", "EEE, MMM d · HH:mm");
    }
  }, [effectiveRemindAt, timezone]);

  const handleSubmit = () => {
    // Re-evaluate against the live clock on submit so an open dialog never sends
    // an expired relative timestamp (e.g. "in 5 minutes" left open for 10 min).
    const fresh = parseQuickCapture(rawInput, timezone, {
      defaultKind,
      referenceNow: new Date(),
    });
    const titleToSave = ignoreDetectedDate
      ? fresh.bodyText.trim()
      : fresh.cleanTitle;
    const remindAtToSave = ignoreDetectedDate ? null : fresh.remindAtUtcMs;

    if (!titleToSave || isPending) return;

    const freshFormatted = remindAtToSave
      ? (() => {
          try {
            return formatInTimeZone(
              remindAtToSave,
              timezone,
              "EEE, MMM d · HH:mm"
            );
          } catch {
            return formatInTimeZone(remindAtToSave, "UTC", "EEE, MMM d · HH:mm");
          }
        })()
      : null;

    startTransition(async () => {
      if (fresh.kind === "task") {
        const result = await createTaskAction({
          title: titleToSave,
          priority,
          dueAt: remindAtToSave,
          remindAt: remindAtToSave,
        });

        if (!result.ok) {
          toast.error(result.error.message);
          return;
        }

        await invalidate(["tasks", "reminders", "sidebar"]);
        toast.success(
          result.data.reminder && freshFormatted
            ? `Task captured with reminder (${freshFormatted})`
            : "Task added to Inbox"
        );
        handleOpenChange(false);
        return;
      }

      const tags = tagsText
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean);

      const result = await createNoteAction({
        title: titleToSave,
        content: "",
        tags,
        remindAt: remindAtToSave,
      });

      if (!result.ok) {
        toast.error(result.error.message);
        return;
      }

      await invalidate(["notes", "reminders", "sidebar"]);
      toast.success(
        result.data.reminder && freshFormatted
          ? `Note saved with reminder (${freshFormatted})`
          : "Note saved"
      );
      handleOpenChange(false);
    });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Avoid trapping standard Tab focus traversal (WCAG 2.1.2); use Alt+M or Ctrl+Tab to switch mode.
    if (
      (event.altKey && event.key.toLowerCase() === "m") ||
      (event.ctrlKey && event.key === "Tab")
    ) {
      event.preventDefault();
      setDefaultKind((prev) => (prev === "task" ? "note" : "task"));
      return;
    }

    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      handleSubmit();
    }
  };

  // Highlight detected phrase inline as an ochre pill, or explain an ignored past phrase
  const renderHighlightedPreview = () => {
    if (!parsed.bodyText.trim()) return null;

    if (parsed.detectedRange && parsed.detectedPhrase && parsed.remindAtUtcMs) {
      if (ignoreDetectedDate) {
        return (
          <div
            aria-live="polite"
            className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-2 text-xs text-muted-foreground"
          >
            <span>
              Kept &ldquo;{parsed.detectedPhrase}&rdquo; as literal text — no
              reminder attached.
            </span>
            <button
              type="button"
              onClick={() => setIgnoreDetectedDate(false)}
              className="inline-flex min-h-7 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-foreground hover:bg-muted md:min-h-5"
            >
              <RotateCcw className="size-3" />
              Use reminder
            </button>
          </div>
        );
      }

      const { start, end } = parsed.detectedRange;
      const before = parsed.bodyText.slice(0, start);
      const match = parsed.bodyText.slice(start, end);
      const after = parsed.bodyText.slice(end);

      return (
        <div
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-2 text-xs"
        >
          <div className="min-w-0 leading-relaxed text-foreground">
            <span>{before}</span>
            <span className="inline-flex items-center gap-1 rounded border border-reminder/35 bg-reminder/15 px-1.5 py-0.5 font-medium text-reminder">
              <Bell className="size-3" />
              {match}
            </span>
            <span>{after}</span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {formattedReminder ? (
              <span className="mono-tabular text-[11px] font-medium text-reminder">
                {formattedReminder}
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => setIgnoreDetectedDate(true)}
              aria-label={`Keep "${match}" as plain text without a reminder`}
              className="inline-flex min-h-7 items-center gap-0.5 rounded border border-border px-1.5 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground md:min-h-5"
            >
              <X className="size-2.5" />
              Keep as text
            </button>
          </div>
        </div>
      );
    }

    if (parsed.ignoredPastPhrase) {
      return (
        <div
          aria-live="polite"
          className="flex items-center gap-2 rounded-md border border-border bg-background px-2.5 py-2 text-[11px] text-muted-foreground"
        >
          <Clock className="size-3.5 shrink-0 text-muted-foreground" />
          <span>
            Past date (&ldquo;{parsed.ignoredPastPhrase}&rdquo;) — kept in title,
            no reminder scheduled.
          </span>
        </div>
      );
    }

    return null;
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent mobileFullScreen className="gap-3 border-border bg-card p-4 sm:max-w-[540px]">
        <DialogHeader className="space-y-1 text-left">
          <div className="flex items-center justify-between pr-6">
            <DialogTitle className="text-sm font-semibold tracking-tight">
              Quick capture
            </DialogTitle>
            <div className="inline-flex items-center rounded-md border border-border bg-background p-0.5">
              <button
                type="button"
                onClick={() => setDefaultKind("task")}
                className={cn(
                  "inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors",
                  parsed.kind === "task"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <CheckSquare className="size-3" />
                Task
              </button>
              <button
                type="button"
                onClick={() => setDefaultKind("note")}
                className={cn(
                  "inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-colors",
                  parsed.kind === "note"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                <FileText className="size-3" />
                Note
              </button>
            </div>
          </div>
          <DialogDescription className="text-[11px] text-muted-foreground">
            Type naturally (e.g. &ldquo;Pay Umeme bill halfway of tomorrow&rdquo;
            or &ldquo;Renew lease mid-June&rdquo;). Press{" "}
            <kbd className="mono-tabular rounded border border-border bg-background px-1 py-0.5 text-[10px]">
              Alt+M
            </kbd>{" "}
            or prefix with{" "}
            <code className="mono-tabular rounded border border-border bg-background px-1 py-0.5 text-[10px]">
              n:
            </code>{" "}
            for notes.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2.5">
          <AgentInput
            autoFocus
            name="quickCaptureInput"
            label="Quick Capture"
            hideLabel
            placeholder={
              parsed.kind === "task"
                ? "Pay Umeme bill tomorrow 9am · or mid-June"
                : "n: Renewal PIN or meeting note (optional future date)"
            }
            value={rawInput}
            onValueChange={(nextValue) => {
              setRawInput(nextValue);
              setIgnoreDetectedDate(false);
            }}
            onKeyDown={handleKeyDown}
            className="mira-row bg-background text-xs"
          />

          {renderHighlightedPreview()}

          {parsed.kind === "task" ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                <span className="mr-1 text-[11px] text-muted-foreground">
                  Priority:
                </span>
                {(["none", "low", "medium", "high"] as const).map((level) => (
                  <button
                    key={level}
                    type="button"
                    onClick={() => setPriority(level)}
                    className={cn(
                      "rounded border px-2 py-0.5 text-[11px] capitalize transition-colors",
                      priority === level
                        ? "border-foreground bg-primary text-primary-foreground"
                        : "border-border bg-background text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {level}
                  </button>
                ))}
              </div>
              {effectiveRemindAt ? (
                <Badge
                  variant="outline"
                  className="gap-1 border-reminder/40 bg-reminder/10 text-[10px] font-normal text-reminder"
                >
                  <Bell className="size-2.5" />
                  Auto-reminder attached
                </Badge>
              ) : null}
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <Input
                name="quickCaptureTags"
                aria-label="Note tags"
                placeholder="Optional tags (comma-separated, e.g. bills, reference)"
                value={tagsText}
                onChange={(e) => setTagsText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    handleSubmit();
                  }
                }}
                className="h-7 flex-1 bg-background text-xs"
              />
              {effectiveRemindAt ? (
                <Badge
                  variant="outline"
                  className="shrink-0 gap-1 border-reminder/40 bg-reminder/10 text-[10px] font-normal text-reminder"
                >
                  <Bell className="size-2.5" />
                  Timed note
                </Badge>
              ) : (
                <Badge
                  variant="secondary"
                  className="shrink-0 text-[10px] font-normal"
                >
                  Quiet note
                </Badge>
              )}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-border pt-2.5">
          <span className="mono-tabular text-[10px] text-muted-foreground">
            TZ · {timezone}
          </span>
          <Button
            type="button"
            size="sm"
            disabled={!effectiveTitle || isPending}
            onClick={handleSubmit}
            className="mira-row gap-1.5 px-3 text-xs"
          >
            {isPending ? (
              <>
                <Loader2 className="size-3 animate-spin" />
                Saving…
              </>
            ) : (
              <>
                <span>
                  Create {parsed.kind === "task" ? "Task" : "Note"}
                </span>
                <CornerDownLeft className="size-3 opacity-70" />
              </>
            )}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
