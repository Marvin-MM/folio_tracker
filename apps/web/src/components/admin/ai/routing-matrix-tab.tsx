"use client";

import { useState, useTransition } from "react";
import {
  ArrowDown,
  ArrowUp,
  Plus,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import {
  TASK_PROFILES,
  type AiCredentialSummary,
  type TaskProfile,
} from "@repo/contracts";
import type {
  AiModelRecord,
  AiProviderRecord,
  AiRoutingRuleRecord,
} from "@repo/db/schema";
import {
  adminCreateAiRoutingRuleAction,
  adminDeleteAiRoutingRuleAction,
  adminReorderAiRoutingRulesAction,
  adminResetCircuitBreakerAction,
  adminUpdateAiRoutingRuleAction,
} from "@/actions/admin-ai";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { LiveRuntimeCircuitBreakerState } from "./types";

interface RoutingMatrixTabProps {
  providers: AiProviderRecord[];
  credentials: AiCredentialSummary[];
  models: AiModelRecord[];
  routingRules: AiRoutingRuleRecord[];
  runtime: LiveRuntimeCircuitBreakerState;
  onMutated: () => Promise<void>;
}

const PROFILE_META: Record<
  TaskProfile,
  { label: string; description: string }
> = {
  fast_router: {
    label: "Fast Router",
    description: "Short turns (<2.5K tokens) prioritizing ultra-fast Groq streaming.",
  },
  reasoning_planner: {
    label: "Reasoning Planner",
    description: "Multi-step planning, scheduling, and workspace tool orchestration.",
  },
  research_synthesizer: {
    label: "Research Synthesizer",
    description: "Heavy >8K token web research & Operations drafting (bypasses 8K TPM caps).",
  },
  prompt_guard: {
    label: "Prompt Guard",
    description: "Untrusted web/collaborator injection firewall (Llama Prompt Guard 2 22M).",
  },
};

export function RoutingMatrixTab({
  providers,
  credentials,
  models,
  routingRules,
  runtime,
  onMutated,
}: RoutingMatrixTabProps) {
  const [isPending, startTransition] = useTransition();
  const [activeProfile, setActiveProfile] =
    useState<TaskProfile>("fast_router");
  const [newModelRowId, setNewModelRowId] = useState(models[0]?.id ?? "");
  const [newMaxTokens, setNewMaxTokens] = useState("");
  const [allowLogging, setAllowLogging] = useState(false);

  const providersById = new Map(providers.map((p) => [p.id, p]));
  const modelsById = new Map(models.map((m) => [m.id, m]));
  const credsById = new Map(credentials.map((c) => [c.id, c]));

  const profileRules = routingRules
    .filter((r) => r.taskProfile === activeProfile)
    .sort((a, b) => a.priority - b.priority || a.id.localeCompare(b.id));

  const cooldowns = runtime.snapshot?.cooldowns ?? [];
  const cooldownsByModelId = new Map<string, typeof cooldowns>();
  for (const cd of cooldowns) {
    const list = cooldownsByModelId.get(cd.modelId) ?? [];
    list.push(cd);
    cooldownsByModelId.set(cd.modelId, list);
  }

  const handleAddRule = (e: React.FormEvent) => {
    e.preventDefault();
    const targetModelId = newModelRowId || models[0]?.id;
    if (!targetModelId) return;

    startTransition(async () => {
      const parsedMax = newMaxTokens.trim()
        ? Number.parseInt(newMaxTokens.trim(), 10)
        : null;
      const nextPriority =
        profileRules.length > 0
          ? profileRules[profileRules.length - 1]!.priority + 10
          : 10;

      const res = await adminCreateAiRoutingRuleAction({
        taskProfile: activeProfile,
        modelRowId: targetModelId,
        priority: nextPriority,
        maxEstimatedInputTokens:
          parsedMax !== null && Number.isFinite(parsedMax) && parsedMax > 0
            ? parsedMax
            : null,
        allowPromptLoggingModels: allowLogging,
        isEnabled: true,
      });
      if (!res.ok) return void toast.error(res.error.message);
      setNewMaxTokens("");
      setAllowLogging(false);
      await onMutated();
      toast.success("Added fallback rule.");
    });
  };

  const handleMove = (index: number, delta: -1 | 1) => {
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= profileRules.length) return;
    const ids = profileRules.map((r) => r.id);
    const [moved] = ids.splice(index, 1);
    if (!moved) return;
    ids.splice(targetIndex, 0, moved);

    startTransition(async () => {
      const res = await adminReorderAiRoutingRulesAction({
        taskProfile: activeProfile,
        orderedRuleIds: ids,
      });
      if (!res.ok) return void toast.error(res.error.message);
      await onMutated();
      toast.success("Updated fallback order.");
    });
  };

  const handleToggleRule = (rule: AiRoutingRuleRecord) => {
    startTransition(async () => {
      const res = await adminUpdateAiRoutingRuleAction({
        id: rule.id,
        isEnabled: !rule.isEnabled,
      });
      if (!res.ok) return void toast.error(res.error.message);
      await onMutated();
    });
  };

  const handleDeleteRule = (rule: AiRoutingRuleRecord) => {
    startTransition(async () => {
      const res = await adminDeleteAiRoutingRuleAction({ id: rule.id });
      if (!res.ok) return void toast.error(res.error.message);
      await onMutated();
      toast.success("Removed routing rule.");
    });
  };

  const handleResetCooldown = (credentialId: string, modelId: string) => {
    startTransition(async () => {
      const res = await adminResetCircuitBreakerAction({
        credentialId,
        modelId,
      });
      if (!res.ok) return void toast.error(res.error.message);
      await onMutated();
      toast.success("Circuit breaker cooldown cleared.");
    });
  };

  const handleResetAllCooldowns = () => {
    startTransition(async () => {
      const res = await adminResetCircuitBreakerAction({ resetAll: true });
      if (!res.ok) return void toast.error(res.error.message);
      await onMutated();
      toast.success(`Cleared ${res.data.clearedCount} active cooldown(s).`);
    });
  };

  return (
    <div className="space-y-5">
      {/* Task Profile Selector */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {TASK_PROFILES.map((profile) => {
          const meta = PROFILE_META[profile];
          const count = routingRules.filter(
            (r) => r.taskProfile === profile && r.isEnabled
          ).length;
          const selected = activeProfile === profile;
          return (
            <button
              key={profile}
              type="button"
              onClick={() => setActiveProfile(profile)}
              className={cn(
                "flex flex-col items-start gap-1 rounded-md border p-3 text-left transition-colors",
                selected
                  ? "border-foreground bg-card text-foreground"
                  : "border-border bg-card/50 text-muted-foreground hover:bg-card hover:text-foreground"
              )}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="text-xs font-semibold">{meta.label}</span>
                <Badge
                  variant="outline"
                  className="mono-tabular border-border text-[10px]"
                >
                  {count}
                </Badge>
              </div>
              <p className="text-[11px] leading-snug text-muted-foreground">
                {meta.description}
              </p>
            </button>
          );
        })}
      </div>

      {/* Add Rule Inline Bar */}
      <form
        onSubmit={handleAddRule}
        className="flex flex-wrap items-end gap-2.5 rounded-md border border-border bg-card p-3"
      >
        <div className="min-w-48 flex-1 space-y-1">
          <label
            htmlFor="routing-model-select"
            className="text-[11px] font-medium text-foreground"
          >
            Append Model to {PROFILE_META[activeProfile].label}
          </label>
          <select
            id="routing-model-select"
            value={newModelRowId || models[0]?.id || ""}
            onChange={(e) => setNewModelRowId(e.target.value)}
            className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
          >
            {models.map((m) => {
              const p = providersById.get(m.providerId);
              return (
                <option key={m.id} value={m.id}>
                  {p?.displayName ?? "?"} · {m.displayName} ({m.modelId})
                </option>
              );
            })}
          </select>
        </div>
        <div className="w-44 space-y-1">
          <label
            htmlFor="routing-max-tokens"
            className="text-[11px] font-medium text-foreground"
          >
            Max Input Tokens
          </label>
          <Input
            id="routing-max-tokens"
            type="number"
            min={64}
            placeholder="e.g. 2500"
            value={newMaxTokens}
            onChange={(e) => setNewMaxTokens(e.target.value)}
            className="mono-tabular h-9 text-xs"
          />
        </div>
        <label className="inline-flex h-9 items-center gap-1.5 px-1 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={allowLogging}
            onChange={(e) => setAllowLogging(e.target.checked)}
          />
          <span>Allow Logging</span>
        </label>
        <Button
          type="submit"
          size="sm"
          disabled={isPending || models.length === 0}
          className="mira-row gap-1 text-xs"
        >
          <Plus className="size-3.5" aria-hidden="true" />
          <span>Add Fallback</span>
        </Button>
      </form>

      {/* Ordered Fallback Chain */}
      <div className="divide-y divide-border rounded-md border border-border bg-card">
        {profileRules.length === 0 ? (
          <p className="p-5 text-center text-xs text-muted-foreground">
            No routing rules configured for {PROFILE_META[activeProfile].label}.
          </p>
        ) : (
          profileRules.map((rule, index) => {
            const model = modelsById.get(rule.modelRowId);
            const provider = model
              ? providersById.get(model.providerId)
              : undefined;
            const activeModelCooldowns = model
              ? (cooldownsByModelId.get(model.modelId) ?? [])
              : [];

            return (
              <div
                key={rule.id}
                className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
              >
                <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                  <span className="mono-tabular flex size-6 items-center justify-center rounded border border-border bg-muted text-[11px] font-medium text-foreground">
                    {index + 1}
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-foreground">
                        {model?.displayName ?? "Deleted model"}
                      </span>
                      <Badge
                        variant="outline"
                        className="border-border text-[10px] font-normal text-muted-foreground"
                      >
                        {provider?.displayName ?? "Unknown"}
                      </Badge>
                      {activeModelCooldowns.length > 0 ? (
                        <Badge
                          variant="outline"
                          className="mono-tabular border-reminder/40 bg-reminder/10 text-[10px] text-reminder"
                        >
                          Cooldown{" "}
                          {Math.max(
                            ...activeModelCooldowns.map(
                              (c) => c.cooldownRemainingSec
                            )
                          )}
                          s
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="border-done/40 bg-done/10 text-[10px] text-done"
                        >
                          Healthy
                        </Badge>
                      )}
                      {!rule.isEnabled ? (
                        <Badge
                          variant="outline"
                          className="border-border bg-muted text-[10px] text-muted-foreground"
                        >
                          Disabled
                        </Badge>
                      ) : null}
                    </div>
                    <p className="mono-tabular mt-0.5 text-[11px] text-muted-foreground">
                      Priority {rule.priority} · Max input:{" "}
                      {rule.maxEstimatedInputTokens
                        ? `${rule.maxEstimatedInputTokens.toLocaleString()} tok`
                        : "model limit"}
                      {model?.effectiveTpmCap
                        ? ` · Effective TPM cap: ${model.effectiveTpmCap.toLocaleString()}`
                        : ""}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={isPending || index === 0}
                    onClick={() => handleMove(index, -1)}
                    aria-label="Move rule higher"
                    className="mira-row px-2"
                  >
                    <ArrowUp className="size-3.5" aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={isPending || index === profileRules.length - 1}
                    onClick={() => handleMove(index, 1)}
                    aria-label="Move rule lower"
                    className="mira-row px-2"
                  >
                    <ArrowDown className="size-3.5" aria-hidden="true" />
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={isPending}
                    onClick={() => handleToggleRule(rule)}
                    className="mira-row px-2 text-xs text-muted-foreground hover:text-foreground"
                  >
                    {rule.isEnabled ? "Pause" : "Enable"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={isPending}
                    onClick={() => handleDeleteRule(rule)}
                    aria-label="Delete routing rule"
                    className="mira-row px-2 text-muted-foreground hover:text-overdue"
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Live Redis Circuit Breakers Panel */}
      <section className="rounded-md border border-border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 py-2.5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="size-4 text-done" aria-hidden="true" />
            <div>
              <h3 className="text-xs font-semibold text-foreground">
                Live Redis Circuit Breakers
              </h3>
              <p className="text-[11px] text-muted-foreground">
                {runtime.reachable
                  ? `Connected (${runtime.snapshot?.backend ?? "memory"} backend)`
                  : `Agent runtime offline (${runtime.error ?? "unreachable"})`}
              </p>
            </div>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isPending || !runtime.reachable || cooldowns.length === 0}
            onClick={handleResetAllCooldowns}
            className="mira-row gap-1.5 border-border bg-background text-xs"
          >
            <RotateCcw className="size-3" aria-hidden="true" />
            <span>Reset All Cooldowns</span>
          </Button>
        </div>

        <div className="divide-y divide-border">
          {cooldowns.length === 0 ? (
            <div className="flex items-center justify-between px-3.5 py-3 text-xs text-muted-foreground">
              <span>All provider credentials are currently clear of cooldowns.</span>
              <Badge
                variant="outline"
                className="border-done/40 bg-done/10 text-[10px] text-done"
              >
                Healthy
              </Badge>
            </div>
          ) : (
            cooldowns.map((entry) => {
              const cred = credsById.get(entry.credentialId);
              return (
                <div
                  key={`${entry.credentialId}:${entry.modelId}`}
                  className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-medium text-foreground">
                        {entry.modelId}
                      </span>
                      <span className="text-muted-foreground">
                        {cred
                          ? `${cred.label} (••••${cred.keyLast4})`
                          : entry.credentialId}
                      </span>
                      <Badge
                        variant="outline"
                        className="mono-tabular border-reminder/40 bg-reminder/10 text-[10px] text-reminder"
                      >
                        Cooldown {entry.cooldownRemainingSec}s
                      </Badge>
                    </div>
                    {entry.reason ? (
                      <p className="mt-0.5 font-mono text-[11px] text-muted-foreground">
                        {entry.reason}
                      </p>
                    ) : null}
                  </div>

                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isPending}
                    onClick={() =>
                      handleResetCooldown(entry.credentialId, entry.modelId)
                    }
                    className="mira-row gap-1 border-border bg-background text-xs"
                  >
                    <RotateCcw className="size-3" aria-hidden="true" />
                    <span>Reset</span>
                  </Button>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
