"use client";

import { useState, useTransition } from "react";
import { formatInTimeZone } from "date-fns-tz";
import {
  Activity,
  AlertTriangle,
  BellRing,
  CheckCircle2,
  Loader2,
  MousePointerClick,
  PauseCircle,
  Play,
  RefreshCw,
  Server,
  ShieldCheck,
  Users,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import type {
  AdminManualTickResultDto,
  AdminNudgeAnalyticsDto,
  AdminNudgeDryRunDto,
  AdminPipelineDiagnosticsDto,
  AdminReconcileRemindersResultDto,
  NudgeSuppressionReason,
  SystemNudgeCategory,
} from "@repo/contracts";
import {
  getAdminNudgeAnalyticsAction,
  getAdminPipelineDiagnosticsAction,
  reconcilePendingRemindersNowAction,
  runAdminNudgeDryRunAction,
  runAdminNudgeTickNowAction,
} from "@/actions/nudges";
import { AdminNudgeCharts } from "@/components/admin/nudges/admin-nudge-charts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const CATEGORY_LABELS: Record<SystemNudgeCategory, string> = {
  habit_streak_save: "Habit Streak Save",
  habit_momentum: "Habit Momentum",
  task_focus: "Task Focus",
  operation_resume: "Operation Resume",
  circle_social: "Circle & Invites",
  project_collab: "Shared Project",
  note_spark: "Pinned Note",
  feature_discovery: "Feature Discovery",
  cold_start: "Cold Start",
  all_done_celebration: "All-Done Celebration",
};

const SUPPRESSION_LABELS: Record<NudgeSuppressionReason, string> = {
  no_push_subscription: "No push device",
  manually_disabled: "Opted out",
  fatigue_auto_paused: "Fatigue auto-paused",
  quiet_hours: "Quiet hours (22:00–07:00)",
  hour_mismatch: "Different target hour",
  already_sent_today: "Already sent today",
  recently_active: "Active within 3h",
  fatigue_backoff_active: "Fatigue backoff active",
  explicit_evening_checkin_overlap: "Evening check-in overlap",
  no_candidate: "Finished / no candidate",
};

interface AdminNudgesViewProps {
  initialData: AdminNudgeAnalyticsDto;
  initialDiagnostics?: AdminPipelineDiagnosticsDto;
  timezone: string;
}

export function AdminNudgesView({
  initialData,
  initialDiagnostics,
  timezone,
}: AdminNudgesViewProps) {
  const [data, setData] = useState<AdminNudgeAnalyticsDto>(initialData);
  const [diagnostics, setDiagnostics] = useState<
    AdminPipelineDiagnosticsDto | undefined
  >(initialDiagnostics);
  const [dryRun, setDryRun] = useState<AdminNudgeDryRunDto | null>(null);
  const [lastTick, setLastTick] = useState<AdminManualTickResultDto | null>(
    null
  );
  const [lastReconcile, setLastReconcile] =
    useState<AdminReconcileRemindersResultDto | null>(null);
  const [isLoadingPeriod, startPeriodTransition] = useTransition();
  const [isRunningDryRun, startDryRunTransition] = useTransition();
  const [isRunningTick, startTickTransition] = useTransition();
  const [isReconciling, startReconcileTransition] = useTransition();

  const handleSelectPeriod = (days: 7 | 30) => {
    startPeriodTransition(async () => {
      const [analyticsRes, diagRes] = await Promise.all([
        getAdminNudgeAnalyticsAction({ days }),
        getAdminPipelineDiagnosticsAction(),
      ]);
      if (!analyticsRes.ok) {
        toast.error(analyticsRes.error.message);
        return;
      }
      setData(analyticsRes.data);
      if (diagRes.ok) setDiagnostics(diagRes.data);
    });
  };

  const handleRunDryRun = () => {
    startDryRunTransition(async () => {
      const res = await runAdminNudgeDryRunAction();
      if (!res.ok) {
        toast.error(res.error.message);
        return;
      }
      setDryRun(res.data);
    });
  };

  const handleRunTickNow = () => {
    startTickTransition(async () => {
      const res = await runAdminNudgeTickNowAction();
      if (!res.ok) {
        toast.error(res.error.message);
        return;
      }
      setLastTick(res.data.tick);
      setDiagnostics(res.data.diagnostics);
      const analyticsRes = await getAdminNudgeAnalyticsAction({
        days: data.periodDays,
      });
      if (analyticsRes.ok) setData(analyticsRes.data);
      toast.success(
        `Hourly tick ran: ${res.data.tick.delivered} delivered, ${res.data.tick.skipped} skipped.`
      );
    });
  };

  const handleReconcileReminders = () => {
    startReconcileTransition(async () => {
      const res = await reconcilePendingRemindersNowAction();
      if (!res.ok) {
        toast.error(res.error.message);
        return;
      }
      setLastReconcile(res.data.reconcile);
      setDiagnostics(res.data.diagnostics);
      toast.success(
        `Reconciled ${res.data.reconcile.reconciledReminders} reminder(s) and ${res.data.reconcile.reconciledNotifications} queued notification(s).`
      );
    });
  };

  const kpiCards = [
    {
      label: "Push-Enabled Users",
      value: String(data.kpis.pushEnabledUsers),
      icon: Users,
      sub: "Active non-suspended devices",
    },
    {
      label: "Daily Nudges Opted-In",
      value: String(data.kpis.optedInUsers),
      icon: BellRing,
      sub:
        data.kpis.pushEnabledUsers > 0
          ? `${Math.round((data.kpis.optedInUsers / data.kpis.pushEnabledUsers) * 100)}% of push users`
          : "0% of push users",
    },
    {
      label: `Delivered (${data.periodDays}d)`,
      value: String(data.kpis.deliveredCount),
      icon: Activity,
      sub: `${data.kpis.clickedCount} attributed opens`,
    },
    {
      label: "Overall CTR",
      value: `${data.kpis.ctrPercent.toFixed(1)}%`,
      icon: MousePointerClick,
      sub: "Push click-through rate",
    },
    {
      label: "Fatigue Auto-Paused",
      value: String(data.kpis.autoPausedUsers),
      icon: PauseCircle,
      sub: "Paused at >= 9 ignored",
    },
  ] as const;

  const suppressionEntries = dryRun
    ? (
        Object.entries(dryRun.suppressedByReason) as Array<
          [NudgeSuppressionReason, number]
        >
      ).sort((a, b) => b[1] - a[1])
    : [];

  const predictedCategoryEntries = dryRun
    ? (
        Object.entries(dryRun.predictedByCategory) as Array<
          [SystemNudgeCategory, number]
        >
      ).sort((a, b) => b[1] - a[1])
    : [];

  return (
    <div
      data-agent-hidden
      className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-4 p-4 md:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <h1 className="text-base font-semibold tracking-tight text-foreground">
              Daily System Nudges
            </h1>
            <Badge
              variant="outline"
              className="border-border bg-card text-[10px] font-normal text-muted-foreground"
            >
              Push Only · Zero LLM
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Delivery health, click attribution, category CTR performance, and
            anonymized hourly tick dry-runs.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Analytics period"
            className="inline-flex items-center rounded-md border border-border bg-muted p-0.5"
          >
            {([7, 30] as const).map((days) => {
              const active = data.periodDays === days;
              return (
                <button
                  key={days}
                  type="button"
                  disabled={isLoadingPeriod}
                  onClick={() => handleSelectPeriod(days)}
                  aria-pressed={active}
                  className={cn(
                    "mira-row mono-tabular rounded px-2.5 text-xs font-medium transition-colors",
                    active
                      ? "bg-card text-foreground shadow-2xs"
                      : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  {days}d
                </button>
              );
            })}
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isLoadingPeriod}
            onClick={() => handleSelectPeriod(data.periodDays)}
            aria-label="Refresh analytics"
            className="mira-row gap-1.5 border-border bg-card text-xs"
          >
            <RefreshCw
              className={cn("size-3.5", isLoadingPeriod && "animate-spin")}
              aria-hidden="true"
            />
            Refresh
          </Button>
        </div>
      </div>

      <section
        aria-label="Daily nudge KPIs"
        className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5"
      >
        {kpiCards.map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.label}
              className="rounded-md border border-border bg-card px-3 py-2.5"
            >
              <div className="flex items-center justify-between gap-1.5 text-[11px] text-muted-foreground">
                <span className="truncate">{card.label}</span>
                <Icon className="size-3.5 shrink-0" aria-hidden="true" />
              </div>
              <p className="mono-tabular mt-1 text-xl font-semibold tracking-tight text-foreground">
                {card.value}
              </p>
              <p className="mt-0.5 truncate text-[10px] text-muted-foreground">
                {card.sub}
              </p>
            </div>
          );
        })}
      </section>

      {diagnostics ? (
        <section
          aria-label="Automation pipeline health"
          data-testid="admin-pipeline-diagnostics"
          className="rounded-md border border-border bg-card p-3.5 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="flex items-center gap-1.5">
                <Server className="size-3.5 text-foreground" aria-hidden="true" />
                <h2 className="text-xs font-semibold tracking-tight text-foreground">
                  Push, Reminder &amp; Inngest Pipeline Health
                </h2>
              </div>
              <p className="text-[11px] text-muted-foreground">
                Live runtime diagnostics for automated Inngest crons, VAPID push
                transport, and scheduled reminder outbox health.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isRunningTick}
                onClick={handleRunTickNow}
                className="mira-row gap-1.5 border-border bg-background text-xs"
              >
                {isRunningTick ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Zap className="size-3.5 text-done" aria-hidden="true" />
                )}
                Run Hourly Tick Now
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isReconciling}
                onClick={handleReconcileReminders}
                className="mira-row gap-1.5 border-border bg-background text-xs"
              >
                {isReconciling ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <RefreshCw className="size-3.5 text-collab" aria-hidden="true" />
                )}
                Reconcile Reminders
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <Badge
              variant="outline"
              className={cn(
                "mono-tabular",
                diagnostics.inngest.mode === "cloud" &&
                  diagnostics.inngest.hasEventKey &&
                  diagnostics.inngest.hasSigningKey
                  ? "border-done/40 bg-done/10 text-done"
                  : "border-reminder/40 bg-reminder/10 text-reminder"
              )}
            >
              Inngest: {diagnostics.inngest.mode === "cloud" ? "Cloud" : "Dev"}
            </Badge>
            <Badge
              variant="outline"
              className={cn(
                "mono-tabular",
                diagnostics.inngest.hasEventKey
                  ? "border-done/40 text-done"
                  : "border-overdue/40 text-overdue"
              )}
            >
              EVENT_KEY: {diagnostics.inngest.hasEventKey ? "Set" : "Missing"}
            </Badge>
            <Badge
              variant="outline"
              className={cn(
                "mono-tabular",
                diagnostics.inngest.hasSigningKey
                  ? "border-done/40 text-done"
                  : "border-overdue/40 text-overdue"
              )}
            >
              SIGNING_KEY: {diagnostics.inngest.hasSigningKey ? "Set" : "Missing"}
            </Badge>
            <Badge
              variant="outline"
              className={cn(
                "mono-tabular",
                diagnostics.vapidStatus === "ready"
                  ? "border-done/40 text-done"
                  : "border-overdue/40 text-overdue"
              )}
            >
              VAPID: {diagnostics.vapidStatus}
            </Badge>
            <Badge
              variant="outline"
              className="mono-tabular border-border bg-background text-muted-foreground"
            >
              Redis: {diagnostics.redisBackend}
            </Badge>
            <Badge
              variant="outline"
              className={cn(
                "mono-tabular",
                diagnostics.reminders.undispatchedCount > 0 ||
                  diagnostics.reminders.overdueScheduledCount > 0
                  ? "border-reminder/40 bg-reminder/10 text-reminder"
                  : "border-border bg-background text-muted-foreground"
              )}
            >
              Reminders: {diagnostics.reminders.scheduledUpcomingCount} upcoming ·{" "}
              {diagnostics.reminders.undispatchedCount} undispatched ·{" "}
              {diagnostics.reminders.overdueScheduledCount} overdue
            </Badge>
          </div>

          {(!diagnostics.inngest.hasEventKey ||
            !diagnostics.inngest.hasSigningKey ||
            diagnostics.inngest.inngestDevEnvSet ||
            diagnostics.cronHeartbeats.every((h) => h.status === "never")) ? (
            <div
              role="note"
              className="flex items-start gap-2 rounded-md border border-reminder/40 bg-reminder/10 px-3 py-2 text-[11px] text-foreground"
            >
              <AlertTriangle
                className="mt-0.5 size-3.5 shrink-0 text-reminder"
                aria-hidden="true"
              />
              <div className="space-y-0.5">
                <p className="font-medium">
                  Automated Inngest crons have not been verified in this runtime yet
                </p>
                <p className="text-muted-foreground">
                  {diagnostics.inngest.inngestDevEnvSet
                    ? "Remove INNGEST_DEV=1 from Vercel Production env vars. "
                    : ""}
                  {!diagnostics.inngest.hasEventKey || !diagnostics.inngest.hasSigningKey
                    ? "Set both INNGEST_EVENT_KEY and INNGEST_SIGNING_KEY on Vercel. "
                    : ""}
                  In Inngest Cloud (Apps → Sync), register{" "}
                  <code className="mono-tabular text-foreground">
                    https://&lt;your-domain&gt;/api/inngest
                  </code>{" "}
                  and confirm Vercel Deployment Protection does not block{" "}
                  <code className="mono-tabular text-foreground">/api/inngest</code>.
                </p>
              </div>
            </div>
          ) : null}

          {lastTick ? (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-done/35 bg-done/10 px-3 py-1.5 text-[11px] text-foreground">
              <CheckCircle2 className="size-3.5 shrink-0 text-done" aria-hidden="true" />
              <span className="mono-tabular">
                Manual tick ({formatInTimeZone(lastTick.executedAtMs, timezone, "HH:mm:ss")}):{" "}
                {lastTick.candidatesChecked} checked · {lastTick.delivered} delivered ·{" "}
                {lastTick.skipped} skipped · {lastTick.failedExpired} expired
              </span>
            </div>
          ) : null}

          {lastReconcile ? (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-background px-3 py-1.5 text-[11px] text-foreground">
              <CheckCircle2 className="size-3.5 shrink-0 text-collab" aria-hidden="true" />
              <span className="mono-tabular">
                Reconcile ({formatInTimeZone(lastReconcile.executedAtMs, timezone, "HH:mm:ss")}):{" "}
                {lastReconcile.reconciledReminders} reminder(s) ·{" "}
                {lastReconcile.reconciledNotifications} notification(s) dispatched
              </span>
            </div>
          ) : null}

          <div className="overflow-x-auto rounded-md border border-border bg-background">
            <table className="w-full min-w-[520px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-muted/40 text-[11px] font-medium text-muted-foreground">
                  <th className="px-3 py-1.5">Cron Job</th>
                  <th className="px-3 py-1.5">Schedule</th>
                  <th className="px-3 py-1.5">Last Heartbeat</th>
                  <th className="px-3 py-1.5">Summary</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {diagnostics.cronHeartbeats.map((hb) => (
                  <tr key={hb.jobId}>
                    <td className="mono-tabular px-3 py-1.5 font-medium text-foreground">
                      {hb.jobId}
                    </td>
                    <td className="mono-tabular px-3 py-1.5 text-[11px] text-muted-foreground">
                      {hb.schedule}
                    </td>
                    <td className="mono-tabular px-3 py-1.5 text-[11px] text-muted-foreground">
                      {hb.lastRunAt
                        ? formatInTimeZone(hb.lastRunAt, timezone, "MMM d · HH:mm")
                        : "Never recorded"}
                    </td>
                    <td className="mono-tabular px-3 py-1.5 text-[11px] text-muted-foreground">
                      {hb.summary ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <AdminNudgeCharts
        dailySeries={data.dailySeries}
        periodDays={data.periodDays}
      />

      <section
        aria-label="Category performance"
        className="rounded-md border border-border bg-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 py-2.5">
          <div>
            <h2 className="text-xs font-semibold tracking-tight text-foreground">
              Category Performance ({data.periodDays}d)
            </h2>
            <p className="text-[11px] text-muted-foreground">
              Ranked by volume and click-through rate to guide template tuning.
            </p>
          </div>
          <span className="mono-tabular text-[10px] text-muted-foreground">
            Updated{" "}
            {formatInTimeZone(data.generatedAtMs, timezone, "MMM d · HH:mm")}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[520px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border bg-muted/40 text-[11px] font-medium text-muted-foreground">
                <th className="px-3.5 py-2">Category</th>
                <th className="px-3 py-2 text-right">Delivered</th>
                <th className="px-3 py-2 text-right">Clicked</th>
                <th className="px-3 py-2 text-right">CTR %</th>
                <th className="px-3.5 py-2 text-right">Last Sent</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {data.categoryPerformance.map((row) => (
                <tr
                  key={row.category}
                  className="hover:bg-muted/25 transition-colors"
                >
                  <td className="px-3.5 py-2">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-foreground">
                        {CATEGORY_LABELS[row.category]}
                      </span>
                      <span className="mono-tabular hidden text-[10px] text-muted-foreground sm:inline">
                        {row.category}
                      </span>
                    </div>
                  </td>
                  <td className="mono-tabular px-3 py-2 text-right text-foreground">
                    {row.delivered}
                  </td>
                  <td className="mono-tabular px-3 py-2 text-right text-foreground">
                    {row.clicked}
                  </td>
                  <td className="mono-tabular px-3 py-2 text-right font-medium text-foreground">
                    {row.ctrPercent.toFixed(1)}%
                  </td>
                  <td className="mono-tabular px-3.5 py-2 text-right text-[11px] text-muted-foreground">
                    {row.lastSentAt
                      ? formatInTimeZone(
                          row.lastSentAt,
                          timezone,
                          "MMM d · HH:mm"
                        )
                      : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section
        aria-label="Manual dry-run inspector"
        className="rounded-md border border-border bg-card p-3.5"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5">
              <ShieldCheck
                className="size-3.5 text-done"
                aria-hidden="true"
              />
              <h2 className="text-xs font-semibold tracking-tight text-foreground">
                Manual Dry-Run Inspector (Next Hourly Tick)
              </h2>
            </div>
            <p className="text-[11px] text-muted-foreground">
              Simulates eligibility and category selection for the upcoming top
              of the hour without sending pushes or exposing any user PII or
              workspace titles.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isRunningDryRun}
            onClick={handleRunDryRun}
            className="mira-row gap-1.5 border-border bg-background text-xs"
          >
            {isRunningDryRun ? (
              <>
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                Inspecting…
              </>
            ) : (
              <>
                <Play className="size-3.5 text-collab" aria-hidden="true" />
                Run Dry-Run Inspection
              </>
            )}
          </Button>
        </div>

        {dryRun ? (
          <div className="mt-3 space-y-3 border-t border-border pt-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge
                variant="outline"
                className="mono-tabular border-border bg-background text-foreground"
              >
                Next tick:{" "}
                {formatInTimeZone(
                  dryRun.evaluatedAtMs,
                  timezone,
                  "MMM d · HH:mm"
                )}
              </Badge>
              <Badge
                variant="outline"
                className="mono-tabular border-border bg-background text-foreground"
              >
                Push users scanned: {dryRun.totalPushUsers}
              </Badge>
              <Badge
                variant="outline"
                className="mono-tabular border-done/40 bg-done/10 text-done"
              >
                Eligible next tick: {dryRun.eligibleNextTick}
              </Badge>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="rounded-md border border-border bg-background p-3">
                <p className="mb-2 text-[11px] font-medium text-foreground">
                  Predicted Categories (Eligible Users)
                </p>
                {predictedCategoryEntries.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">
                    No users eligible in the upcoming hourly tick.
                  </p>
                ) : (
                  <ul className="space-y-1 text-xs">
                    {predictedCategoryEntries.map(([cat, count]) => (
                      <li
                        key={cat}
                        className="flex items-center justify-between gap-2"
                      >
                        <span className="text-muted-foreground">
                          {CATEGORY_LABELS[cat]}
                        </span>
                        <span className="mono-tabular font-medium text-foreground">
                          {count}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded-md border border-border bg-background p-3">
                <p className="mb-2 text-[11px] font-medium text-foreground">
                  Suppression Breakdown (Anonymized Counts)
                </p>
                {suppressionEntries.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">
                    No suppressions recorded in this simulation.
                  </p>
                ) : (
                  <ul className="space-y-1 text-xs">
                    {suppressionEntries.map(([reason, count]) => (
                      <li
                        key={reason}
                        className="flex items-center justify-between gap-2"
                      >
                        <span className="text-muted-foreground">
                          {SUPPRESSION_LABELS[reason]}
                        </span>
                        <span className="mono-tabular font-medium text-foreground">
                          {count}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
