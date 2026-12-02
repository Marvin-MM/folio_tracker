"use client";

import { useState, useTransition } from "react";
import { Gauge, Save } from "lucide-react";
import { toast } from "sonner";
import type { DurableModelUsageSummary } from "@repo/core/dal/ai-admin-repository";
import type { AiQuotaSettingsRecord } from "@repo/db/schema";
import { adminUpdateAiQuotaSettingsAction } from "@/actions/admin-ai";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { LiveRuntimeCircuitBreakerState } from "./types";

interface QuotasTelemetryTabProps {
  quotaSettings: AiQuotaSettingsRecord;
  usageTelemetry: DurableModelUsageSummary[];
  runtime: LiveRuntimeCircuitBreakerState;
  onMutated: () => Promise<void>;
}

export function QuotasTelemetryTab({
  quotaSettings,
  usageTelemetry,
  runtime,
  onMutated,
}: QuotasTelemetryTabProps) {
  const [isPending, startTransition] = useTransition();
  const [dailyStandardTurns, setDailyStandardTurns] = useState(
    String(quotaSettings.dailyStandardTurns)
  );
  const [dailyResearchRuns, setDailyResearchRuns] = useState(
    String(quotaSettings.dailyResearchRuns)
  );
  const [maxStepsPerTurn, setMaxStepsPerTurn] = useState(
    String(quotaSettings.maxStepsPerTurn)
  );

  const handleSaveQuotas = (e: React.FormEvent) => {
    e.preventDefault();
    startTransition(async () => {
      const res = await adminUpdateAiQuotaSettingsAction({
        dailyStandardTurns: Number.parseInt(dailyStandardTurns, 10) || 40,
        dailyResearchRuns: Number.parseInt(dailyResearchRuns, 10) || 0,
        maxStepsPerTurn: Number.parseInt(maxStepsPerTurn, 10) || 6,
      });
      if (!res.ok) return void toast.error(res.error.message);
      await onMutated();
      toast.success("Platform AI quota settings updated.");
    });
  };

  // Merge durable Turso token usage with live Redis failover/429 counters
  const liveTelemetry = runtime.snapshot?.telemetry ?? [];
  const mergedKeys = new Set<string>();
  const tursoByKey = new Map<string, DurableModelUsageSummary>();
  for (const row of usageTelemetry) {
    const key = `${row.providerSlug}::${row.modelId}`;
    mergedKeys.add(key);
    tursoByKey.set(key, row);
  }
  const liveByKey = new Map<string, (typeof liveTelemetry)[number]>();
  for (const row of liveTelemetry) {
    const key = `${row.providerSlug}::${row.modelId}`;
    mergedKeys.add(key);
    liveByKey.set(key, row);
  }

  const combinedRows = [...mergedKeys].sort().map((key) => {
    const [providerSlug, modelId] = key.split("::") as [string, string];
    const durable = tursoByKey.get(key);
    const live = liveByKey.get(key);
    return {
      key,
      providerSlug,
      modelId,
      totalTurns: durable?.totalTurns ?? 0,
      inputTokens: durable?.inputTokens ?? 0,
      outputTokens: durable?.outputTokens ?? 0,
      requests: live?.requests ?? 0,
      failovers: live?.failovers ?? 0,
      rateLimit429s: live?.rateLimit429s ?? 0,
      proactiveCooldowns: live?.proactiveCooldowns ?? 0,
    };
  });

  return (
    <div className="space-y-5">
      <form
        onSubmit={handleSaveQuotas}
        className="rounded-md border border-border bg-card p-4"
      >
        <div className="flex items-center gap-2">
          <Gauge className="size-4 text-collab" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-foreground">
            Per-User Fair-Usage Quotas
          </h2>
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          Enforced via sliding daily Redis counters on{" "}
          <code className="font-mono text-[11px]">apps/agent-api</code> (HTTP{" "}
          <code className="font-mono text-[11px]">429 QuotaExceededError</code>{" "}
          with UTC midnight reset timestamp).
        </p>

        <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="space-y-1">
            <label
              htmlFor="quota-standard-turns"
              className="text-[11px] font-medium text-foreground"
            >
              Daily Standard Turns / User
            </label>
            <Input
              id="quota-standard-turns"
              type="number"
              min={1}
              max={10000}
              value={dailyStandardTurns}
              onChange={(e) => setDailyStandardTurns(e.target.value)}
              className="mono-tabular h-9 text-xs"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="quota-research-runs"
              className="text-[11px] font-medium text-foreground"
            >
              Daily Deep Research Runs / User
            </label>
            <Input
              id="quota-research-runs"
              type="number"
              min={0}
              max={1000}
              value={dailyResearchRuns}
              onChange={(e) => setDailyResearchRuns(e.target.value)}
              className="mono-tabular h-9 text-xs"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="quota-max-steps"
              className="text-[11px] font-medium text-foreground"
            >
              Max Tool Steps / Turn
            </label>
            <Input
              id="quota-max-steps"
              type="number"
              min={1}
              max={30}
              value={maxStepsPerTurn}
              onChange={(e) => setMaxStepsPerTurn(e.target.value)}
              className="mono-tabular h-9 text-xs"
            />
          </div>
        </div>

        <div className="mt-3.5 flex justify-end">
          <Button
            type="submit"
            size="sm"
            disabled={isPending}
            className="mira-row gap-1.5 text-xs"
          >
            <Save className="size-3.5" aria-hidden="true" />
            <span>Save Quotas</span>
          </Button>
        </div>
      </form>

      <section className="rounded-md border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 py-2.5">
          <div>
            <h3 className="text-xs font-semibold text-foreground">
              Token Usage &amp; Failover Telemetry
            </h3>
            <p className="text-[11px] text-muted-foreground">
              Combines persisted Turso token totals with live Redis router
              failover &amp; proactive-throttle metrics.
            </p>
          </div>
          <Badge
            variant="outline"
            className="mono-tabular border-border text-[10px]"
          >
            {combinedRows.length} tracked model(s)
          </Badge>
        </div>

        {combinedRows.length === 0 ? (
          <p className="p-5 text-center text-xs text-muted-foreground">
            No model invocations recorded yet. Usage and failover counters will
            populate automatically as turns execute.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border bg-muted/40 text-[11px] text-muted-foreground">
                <tr>
                  <th className="px-3.5 py-2 font-medium">Provider / Model</th>
                  <th className="px-3 py-2 text-right font-medium">Turns</th>
                  <th className="px-3 py-2 text-right font-medium">
                    Input Tok
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    Output Tok
                  </th>
                  <th className="px-3 py-2 text-right font-medium">
                    Failovers
                  </th>
                  <th className="px-3 py-2 text-right font-medium">429s</th>
                  <th className="px-3.5 py-2 text-right font-medium">
                    Proactive CD
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {combinedRows.map((row) => (
                  <tr key={row.key}>
                    <td className="px-3.5 py-2.5">
                      <span className="font-medium text-foreground">
                        {row.providerSlug}
                      </span>{" "}
                      <span className="font-mono text-[11px] text-muted-foreground">
                        {row.modelId}
                      </span>
                    </td>
                    <td className="mono-tabular px-3 py-2.5 text-right">
                      {row.totalTurns.toLocaleString()}
                    </td>
                    <td className="mono-tabular px-3 py-2.5 text-right">
                      {row.inputTokens.toLocaleString()}
                    </td>
                    <td className="mono-tabular px-3 py-2.5 text-right">
                      {row.outputTokens.toLocaleString()}
                    </td>
                    <td className="mono-tabular px-3 py-2.5 text-right">
                      {row.failovers.toLocaleString()}
                    </td>
                    <td className="mono-tabular px-3 py-2.5 text-right">
                      {row.rateLimit429s.toLocaleString()}
                    </td>
                    <td className="mono-tabular px-3.5 py-2.5 text-right">
                      {row.proactiveCooldowns.toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
