"use client";

import { useRef, useState, useTransition } from "react";
import { formatInTimeZone } from "date-fns-tz";
import {
  BellRing,
  Clock,
  EyeOff,
  Loader2,
  PauseCircle,
  Play,
  Send,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import type {
  NudgePreviewDto,
  NudgeTone,
  SystemNudgeCategory,
  UserNudgePreferencesDto,
  UserNudgeStatusDto,
} from "@repo/contracts";
import {
  resumeDailyNudgesAction,
  sendTestSystemNudgeAction,
  updateNudgePreferencesAction,
} from "@/actions/nudges";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { AgentSelect } from "@/components/ui-agent/agent-select";
import { AgentSwitch } from "@/components/ui-agent/agent-switch";
import { AgentTabs } from "@/components/ui-agent/agent-tabs";

const SMART_DEFAULT_VALUE = "smart";

const CATEGORY_LABELS: Record<SystemNudgeCategory, string> = {
  habit_streak_save: "Habit Streak Save",
  habit_momentum: "Habit Momentum",
  task_focus: "Task Focus",
  operation_resume: "Operation Resume",
  circle_social: "Circle & Invites",
  project_collab: "Shared Project",
  note_spark: "Pinned Note",
  feature_discovery: "Workspace Tip",
  cold_start: "Getting Started",
  all_done_celebration: "Daily Wrap-Up",
};

const PREFERRED_HOUR_PRESETS = [8, 9, 12, 18, 20] as const;

function formatHourOption(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

export interface DailySmartNudgesCardProps {
  initialPreferences: UserNudgePreferencesDto;
  initialPreview: NudgePreviewDto;
  initialStatus?: UserNudgeStatusDto;
  hasActivePushSubscription: boolean;
  timezone: string;
}

function describeDeliveryStatus(
  status: UserNudgeStatusDto,
  timezone: string
): string {
  const windowRange = `${formatHourOption(status.targetLocalHour)}–21:59`;
  if (status.eligibleNow) {
    return `Ready to deliver in today's ${windowRange} window (${timezone}).`;
  }
  switch (status.reason) {
    case "no_push_subscription":
      return "Enable Web Push above on at least one device so automated nudges can arrive.";
    case "manually_disabled":
      return "Daily smart nudges are turned off.";
    case "fatigue_auto_paused":
      return "Auto-paused due to unopened nudges. Click Resume above or open Folio to restart.";
    case "already_sent_today":
      return status.deliveredTodayAt
        ? `Today's daily nudge was already sent at ${formatInTimeZone(status.deliveredTodayAt, timezone, "HH:mm")}.`
        : "Today's daily nudge slot has already been used.";
    case "quiet_hours":
      return `Quiet hours active (22:00–07:00). Next delivery window opens at ${formatHourOption(status.targetLocalHour)}.`;
    case "hour_mismatch":
      return `Scheduled window starts at ${formatHourOption(status.targetLocalHour)} (${windowRange} ${timezone}).`;
    case "recently_active":
      return `Waiting until you've been inactive for 3h (will still deliver anytime through 21:59 ${timezone}).`;
    case "fatigue_backoff_active":
      return "Spacing out alerts while prior nudges were unopened. Active use resets this automatically.";
    case "explicit_evening_checkin_overlap":
      return status.explicitEveningCheckinTime
        ? `Suppressed today because your Evening Habit Check-In (${status.explicitEveningCheckinTime}) already covers today's scheduled habits.`
        : "Suppressed today while your Evening Habit Check-In covers scheduled habits.";
    case "no_candidate":
      return "Everything for today is already complete — Folio stays quiet on finished days.";
    default:
      return `Daily delivery window: ${windowRange} (${timezone}).`;
  }
}

export function DailySmartNudgesCard({
  initialPreferences,
  initialPreview,
  initialStatus,
  hasActivePushSubscription,
  timezone,
}: DailySmartNudgesCardProps) {
  const [prefs, setPrefs] =
    useState<UserNudgePreferencesDto>(initialPreferences);
  const [preview, setPreview] = useState<NudgePreviewDto>(initialPreview);
  const [status, setStatus] = useState<UserNudgeStatusDto | undefined>(
    initialStatus
  );
  const latestPrefsRef = useRef<UserNudgePreferencesDto>(initialPreferences);
  const saveSeqRef = useRef(0);
  const [isSaving, startSaveTransition] = useTransition();
  const [isResuming, startResumeTransition] = useTransition();
  const [isSendingTest, startTestTransition] = useTransition();

  const smartDefaultLabel = `Smart Default (${formatHourOption(preview.smartDefaultHour)})`;
  const effectivePresets =
    prefs.preferredLocalHour !== null &&
    !PREFERRED_HOUR_PRESETS.includes(
      prefs.preferredLocalHour as (typeof PREFERRED_HOUR_PRESETS)[number]
    )
      ? [...PREFERRED_HOUR_PRESETS, prefs.preferredLocalHour].sort(
          (a, b) => a - b
        )
      : [...PREFERRED_HOUR_PRESETS];

  const timeOptions = [
    { value: SMART_DEFAULT_VALUE, label: smartDefaultLabel },
    ...effectivePresets.map((hour) => ({
      value: String(hour),
      label: formatHourOption(hour),
    })),
  ];

  const selectedTimeValue =
    prefs.preferredLocalHour !== null
      ? String(prefs.preferredLocalHour)
      : SMART_DEFAULT_VALUE;

  const commitUpdate = (patch: {
    enabled?: boolean;
    preferredLocalHour?: number | null;
    tone?: NudgeTone;
    privacyMode?: boolean;
  }) => {
    const seq = ++saveSeqRef.current;
    const previousPrefs = latestPrefsRef.current;
    const mergedPrefs: UserNudgePreferencesDto = {
      ...previousPrefs,
      ...patch,
    };
    latestPrefsRef.current = mergedPrefs;
    setPrefs(mergedPrefs);

    startSaveTransition(async () => {
      const res = await updateNudgePreferencesAction({
        enabled: mergedPrefs.enabled,
        preferredLocalHour: mergedPrefs.preferredLocalHour,
        tone: mergedPrefs.tone,
        privacyMode: mergedPrefs.privacyMode,
      });
      if (seq !== saveSeqRef.current) return;
      if (!res.ok) {
        latestPrefsRef.current = previousPrefs;
        setPrefs(previousPrefs);
        toast.error(res.error.message);
        return;
      }
      latestPrefsRef.current = res.data.preferences;
      setPrefs(res.data.preferences);
      setPreview(res.data.preview);
      if (res.data.status) setStatus(res.data.status);
    });
  };

  const handleResume = () => {
    startResumeTransition(async () => {
      const res = await resumeDailyNudgesAction();
      if (!res.ok) {
        toast.error(res.error.message);
        return;
      }
      latestPrefsRef.current = res.data.preferences;
      setPrefs(res.data.preferences);
      if (res.data.status) setStatus(res.data.status);
      toast.success("Daily smart nudges resumed.");
    });
  };

  const handleSendTestNudge = () => {
    startTestTransition(async () => {
      const res = await sendTestSystemNudgeAction();
      if (!res.ok) {
        toast.error(res.error.message);
        return;
      }
      setPreview(res.data.preview);
      if (res.data.result.delivered) {
        toast.success("Test smart nudge delivered to your push device.");
      } else {
        toast.error(
          res.data.result.detail ||
            "No active push subscription could accept the test nudge."
        );
      }
    });
  };

  const isAutoPaused = prefs.autoPausedAt !== null;

  return (
    <Card
      aria-label="Daily Smart Nudges"
      className="border-border bg-card shadow-none"
    >
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="text-sm font-semibold">
                Daily Smart Nudges
              </CardTitle>
              <Badge
                variant="outline"
                className="border-border bg-background text-[10px] font-normal text-muted-foreground"
              >
                Push Only
              </Badge>
            </div>
            <CardDescription className="text-xs leading-relaxed text-muted-foreground">
              Up to 1 tailored push nudge per day based on your habits, tasks,
              notes, projects, or operations — never sent via email, and
              automatically pauses if you have an Evening Habit Check-In active
              or stop clicking.
            </CardDescription>
          </div>
          {isAutoPaused ? (
            <Badge
              variant="outline"
              className="shrink-0 border-reminder/40 bg-reminder/10 text-[10px] font-medium text-reminder"
            >
              Auto-paused
            </Badge>
          ) : prefs.enabled ? (
            <Badge
              variant="outline"
              className="shrink-0 border-done/40 text-[10px] font-normal text-done"
            >
              Active
            </Badge>
          ) : (
            <Badge
              variant="outline"
              className="shrink-0 border-border text-[10px] font-normal text-muted-foreground"
            >
              Off
            </Badge>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-3.5">
        {isAutoPaused ? (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2.5 rounded-md border border-reminder/35 bg-reminder/10 px-3 py-2.5 text-xs"
          >
            <div className="flex items-start gap-2">
              <PauseCircle
                className="mt-0.5 size-4 shrink-0 text-reminder"
                aria-hidden="true"
              />
              <div className="space-y-0.5">
                <p className="font-medium text-foreground">
                  Quietly auto-paused after {prefs.ignoredStreak} unopened
                  nudges
                </p>
                <p className="text-[11px] text-muted-foreground">
                  Folio backs off automatically so alerts never become noise.
                </p>
              </div>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isResuming}
              onClick={handleResume}
              className="mira-row gap-1.5 border-border bg-card text-xs"
            >
              {isResuming ? (
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Play className="size-3.5 text-done" aria-hidden="true" />
              )}
              Resume Daily Nudges
            </Button>
          </div>
        ) : null}

        <AgentSwitch
          label="Enable Daily Smart Nudges"
          description={
            hasActivePushSubscription
              ? "Turn off anytime without affecting your explicit task, note, or habit reminders."
              : "Enable Web Push above to start receiving daily smart nudges on this device."
          }
          checked={prefs.enabled}
          onCheckedChange={(checked) => commitUpdate({ enabled: checked })}
          className="bg-background"
        />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
          <div className="space-y-1.5 rounded-md border border-border bg-background p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                Preferred Time
              </span>
              <span className="mono-tabular truncate text-[10px] text-muted-foreground">
                {timezone}
              </span>
            </div>
            <AgentSelect
              label="Preferred local delivery hour"
              hideLabel
              options={timeOptions}
              value={selectedTimeValue}
              disabled={!prefs.enabled}
              onValueChange={(value) => {
                if (!value) return;
                const nextHour =
                  value === SMART_DEFAULT_VALUE
                    ? null
                    : Number.parseInt(value, 10);
                commitUpdate({
                  preferredLocalHour: Number.isInteger(nextHour)
                    ? nextHour
                    : null,
                });
              }}
              triggerClassName="bg-card"
            />
            <p className="text-[11px] text-muted-foreground">
              {preview.hasEveningCheckinOverlap
                ? "Suppressed on days your Evening Habit Check-In covers scheduled habits."
                : "Delivers from this hour through 21:59 once you're away for 3h (1/day max)."}
            </p>
          </div>

          <div className="space-y-2 rounded-md border border-border bg-background p-3">
            <span className="block text-xs font-medium text-foreground">
              Message Tone
            </span>
            <AgentTabs
              ariaLabel="Message tone"
              value={prefs.tone}
              onValueChange={(value) => {
                if (value === "balanced" || value === "minimal") {
                  commitUpdate({ tone: value });
                }
              }}
              listClassName="w-full grid grid-cols-2"
              tabClassName="w-full whitespace-nowrap px-2"
              tabs={[
                {
                  value: "balanced",
                  label: "Balanced & Playful",
                },
                {
                  value: "minimal",
                  label: "Minimal & Direct",
                },
              ]}
            />
            <p className="text-[11px] text-muted-foreground">
              {prefs.tone === "balanced"
                ? "Warm, human phrasing that varies daily."
                : "Crisp, factual status summaries."}
            </p>
          </div>
        </div>

        <AgentSwitch
          label="Private Lock-Screen Mode"
          description="Replaces specific habit, task, note, project, operation, and friend names with generic copy on lock screens."
          checked={prefs.privacyMode}
          onCheckedChange={(checked) => commitUpdate({ privacyMode: checked })}
          className="bg-background"
        />

        {status ? (
          <div
            data-testid="nudge-delivery-status"
            className="flex items-start gap-2 rounded-md border border-border bg-background px-3 py-2 text-[11px] text-muted-foreground"
          >
            <Clock className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="font-medium text-foreground">
                Current Engine Status
              </p>
              <p>{describeDeliveryStatus(status, timezone)}</p>
              {status.lastDeliveredAt ? (
                <p className="mono-tabular text-[10px] text-muted-foreground">
                  Last automated nudge:{" "}
                  {formatInTimeZone(
                    status.lastDeliveredAt,
                    timezone,
                    "MMM d, yyyy · HH:mm"
                  )}
                </p>
              ) : null}
            </div>
          </div>
        ) : null}

        <div
          aria-live="polite"
          className="space-y-2.5 rounded-md border border-border bg-background p-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Sparkles
                className="size-3.5 text-collab"
                aria-hidden="true"
              />
              <span className="text-xs font-medium text-foreground">
                Live Algorithm Preview
              </span>
              {isSaving ? (
                <Loader2
                  className="size-3 animate-spin text-muted-foreground"
                  aria-hidden="true"
                />
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge
                variant="outline"
                className="border-border bg-card text-[10px] font-normal text-foreground"
              >
                {CATEGORY_LABELS[preview.category]}
              </Badge>
              {preview.privacyMode ? (
                <Badge
                  variant="outline"
                  className="gap-1 border-border bg-card text-[10px] font-normal text-muted-foreground"
                >
                  <EyeOff className="size-2.5" aria-hidden="true" />
                  Lock-screen safe
                </Badge>
              ) : null}
            </div>
          </div>

          <div
            data-testid="nudge-live-preview-card"
            className="flex items-start gap-2.5 rounded-md border border-border bg-card px-3 py-2.5"
          >
            <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border border-border bg-muted text-foreground">
              <BellRing className="size-3.5" aria-hidden="true" />
            </div>
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex items-center justify-between gap-2">
                <p
                  data-testid="nudge-preview-title"
                  className="truncate text-xs font-semibold text-foreground"
                >
                  {preview.title}
                </p>
                <span className="mono-tabular shrink-0 text-[10px] text-muted-foreground">
                  now
                </span>
              </div>
              <p
                data-testid="nudge-preview-body"
                className="text-xs leading-snug text-muted-foreground"
              >
                {preview.body}
              </p>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 pt-1 text-[10px] text-muted-foreground">
                <span className="mono-tabular">{preview.deepLink}</span>
                <span>·</span>
                <span className="mono-tabular">
                  score {preview.score.toFixed(1)}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <p className="text-[11px] text-muted-foreground">
              Test nudges are push-only and never consume your daily cap or
              affect streak stats.
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-agent-confirm="Send a test daily smart nudge push to your subscribed devices?"
              disabled={isSendingTest || !hasActivePushSubscription}
              onClick={handleSendTestNudge}
              className="mira-row gap-1.5 border-border bg-card text-xs"
            >
              {isSendingTest ? (
                <>
                  <Loader2
                    className="size-3.5 animate-spin"
                    aria-hidden="true"
                  />
                  Sending…
                </>
              ) : (
                <>
                  <Send className="size-3.5 text-collab" aria-hidden="true" />
                  Send Test Nudge
                </>
              )}
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
