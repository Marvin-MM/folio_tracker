"use client";

import { formatInTimeZone } from "date-fns-tz";
import { Bell, Clock, RotateCcw, X } from "lucide-react";
import type { ParsedQuickCapture } from "@/lib/natural-language-capture";

function formatPreviewTime(utcMs: number, timezone: string): string {
  try {
    return formatInTimeZone(utcMs, timezone, "EEE, MMM d · HH:mm");
  } catch {
    return formatInTimeZone(utcMs, "UTC", "EEE, MMM d · HH:mm");
  }
}

interface CaptureParsePreviewProps {
  parsed: ParsedQuickCapture;
  timezone: string;
  ignoreDetected: boolean;
  onToggleIgnore: () => void;
}

/**
 * Compact Mira feedback bar shown below inline Task/Note capture inputs.
 * - Shows detected future temporal phrase + formatted local timestamp, with a
 *   1-click "Keep as text" override when the user wants literal title text.
 * - Explains calmly when a past phrase ("last year", "yesterday", earlier today)
 *   was kept in the title without scheduling an invalid past reminder.
 */
export function CaptureParsePreview({
  parsed,
  timezone,
  ignoreDetected,
  onToggleIgnore,
}: CaptureParsePreviewProps) {
  if (parsed.detectedPhrase && parsed.remindAtUtcMs) {
    if (ignoreDetected) {
      return (
        <div
          aria-live="polite"
          className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-1 pt-1.5 text-[11px] text-muted-foreground"
        >
          <span>
            Kept &ldquo;{parsed.detectedPhrase}&rdquo; as text — no reminder set.
          </span>
          <button
            type="button"
            onClick={onToggleIgnore}
            className="inline-flex min-h-7 items-center gap-1 rounded px-1.5 text-[11px] font-medium text-foreground hover:bg-muted md:min-h-5"
          >
            <RotateCcw className="size-2.5" />
            Use reminder
          </button>
        </div>
      );
    }

    return (
      <div
        aria-live="polite"
        className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-1 pt-1.5 text-[11px]"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 rounded border border-reminder/35 bg-reminder/10 px-1.5 py-0.5 font-medium text-reminder">
            <Bell className="size-2.5" />
            {parsed.detectedPhrase}
          </span>
          <button
            type="button"
            onClick={onToggleIgnore}
            aria-label={`Keep "${parsed.detectedPhrase}" as plain text without a reminder`}
            className="inline-flex min-h-7 items-center gap-0.5 rounded px-1.5 text-[10px] text-muted-foreground hover:bg-muted hover:text-foreground md:min-h-5"
          >
            <X className="size-2.5" />
            Keep as text
          </button>
        </div>
        <span className="mono-tabular shrink-0 font-medium text-reminder">
          {formatPreviewTime(parsed.remindAtUtcMs, timezone)}
        </span>
      </div>
    );
  }

  if (parsed.ignoredPastPhrase) {
    return (
      <div
        aria-live="polite"
        className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-1 pt-1.5 text-[11px] text-muted-foreground"
      >
        <span className="inline-flex items-center gap-1.5">
          <Clock className="size-3 shrink-0 text-muted-foreground" />
          <span>
            Past date (&ldquo;{parsed.ignoredPastPhrase}&rdquo;) — kept in title,
            no reminder scheduled.
          </span>
        </span>
      </div>
    );
  }

  return null;
}
