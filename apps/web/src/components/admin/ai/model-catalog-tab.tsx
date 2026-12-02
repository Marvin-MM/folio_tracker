"use client";

import { useState, useTransition } from "react";
import {
  Activity,
  CheckCircle2,
  Loader2,
  Plus,
  Trash2,
  Wrench,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import type { ProbeModelResult, ProbeStatus } from "@repo/contracts";
import type { AiModelRecord, AiProviderRecord } from "@repo/db/schema";
import {
  adminCreateAiModelAction,
  adminDeleteAiModelAction,
  adminProbeAiModelAction,
  adminUpdateAiModelAction,
} from "@/actions/admin-ai";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { LatestProbeMap } from "./types";

interface ModelCatalogTabProps {
  providers: AiProviderRecord[];
  models: AiModelRecord[];
  latestProbes: LatestProbeMap;
  onProbeCompleted: (result: ProbeModelResult) => void;
  onMutated: () => Promise<void>;
}

const PROBE_BADGE_STYLES: Record<ProbeStatus, string> = {
  healthy: "border-done/40 bg-done/10 text-done",
  no_tools: "border-reminder/40 bg-reminder/10 text-reminder",
  failed: "border-overdue/40 bg-overdue/10 text-overdue",
  untested: "border-border bg-muted text-muted-foreground",
};

const PROBE_LABELS: Record<ProbeStatus, string> = {
  healthy: "Healthy",
  no_tools: "No Tools",
  failed: "Failed",
  untested: "Untested",
};

export function ModelCatalogTab({
  providers,
  models,
  latestProbes,
  onProbeCompleted,
  onMutated,
}: ModelCatalogTabProps) {
  const [isPending, startTransition] = useTransition();
  const [probingModelId, setProbingModelId] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);

  const [providerId, setProviderId] = useState(providers[0]?.id ?? "");
  const [modelId, setModelId] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [contextWindow, setContextWindow] = useState("131072");
  const [maxOutputTokens, setMaxOutputTokens] = useState("8192");
  const [effectiveTpmCap, setEffectiveTpmCap] = useState("");
  const [supportsTools, setSupportsTools] = useState(true);
  const [supportsStructuredOutput, setSupportsStructuredOutput] =
    useState(true);
  const [logsPromptsForTraining, setLogsPromptsForTraining] = useState(false);

  const providersById = new Map(providers.map((p) => [p.id, p]));

  const handleAddModel = (e: React.FormEvent) => {
    e.preventDefault();
    const targetProviderId = providerId || providers[0]?.id;
    if (!targetProviderId) {
      toast.error("Create or seed an AI provider first.");
      return;
    }

    startTransition(async () => {
      const parsedTpm = effectiveTpmCap.trim()
        ? Number.parseInt(effectiveTpmCap.trim(), 10)
        : null;
      const res = await adminCreateAiModelAction({
        providerId: targetProviderId,
        modelId: modelId.trim(),
        displayName: displayName.trim(),
        contextWindow: Number.parseInt(contextWindow, 10) || 32_768,
        maxOutputTokens: Number.parseInt(maxOutputTokens, 10) || 4_096,
        effectiveTpmCap:
          parsedTpm !== null && Number.isFinite(parsedTpm) && parsedTpm > 0
            ? parsedTpm
            : null,
        supportsTools,
        supportsStructuredOutput,
        logsPromptsForTraining,
        isEnabled: true,
      });
      if (!res.ok) return void toast.error(res.error.message);
      setModelId("");
      setDisplayName("");
      setEffectiveTpmCap("");
      setShowAddForm(false);
      await onMutated();
      toast.success(`Added model "${res.data.displayName}".`);
    });
  };

  const handleProbe = (model: AiModelRecord) => {
    setProbingModelId(model.id);
    startTransition(async () => {
      try {
        const res = await adminProbeAiModelAction({ modelRowId: model.id });
        if (!res.ok) {
          toast.error(res.error.message);
          return;
        }
        onProbeCompleted(res.data);
        await onMutated();
        if (res.data.status === "healthy") {
          toast.success(
            `${model.displayName} passed live HTTP, JSON, and tool-schema probes (${res.data.latencyMs} ms).`
          );
        } else if (res.data.status === "no_tools") {
          toast.warning(
            `${model.displayName} responded HTTP 200 (${res.data.latencyMs} ms) but failed tool-calling schema compliance.`
          );
        } else {
          toast.error(
            res.data.errorSummary ?? `Live probe failed for ${model.displayName}.`
          );
        }
      } finally {
        setProbingModelId(null);
      }
    });
  };

  const handleTogglePromptLogging = (model: AiModelRecord) => {
    startTransition(async () => {
      const res = await adminUpdateAiModelAction({
        id: model.id,
        logsPromptsForTraining: !model.logsPromptsForTraining,
      });
      if (!res.ok) return void toast.error(res.error.message);
      await onMutated();
      toast.success(
        `${model.displayName} prompt-logging tag ${res.data.logsPromptsForTraining ? "enabled" : "cleared"}.`
      );
    });
  };

  const handleToggleEnabled = (model: AiModelRecord) => {
    startTransition(async () => {
      const res = await adminUpdateAiModelAction({
        id: model.id,
        isEnabled: !model.isEnabled,
      });
      if (!res.ok) return void toast.error(res.error.message);
      await onMutated();
    });
  };

  const handleDelete = (model: AiModelRecord) => {
    startTransition(async () => {
      const res = await adminDeleteAiModelAction({ id: model.id });
      if (!res.ok) return void toast.error(res.error.message);
      await onMutated();
      toast.success(`Removed model "${model.displayName}".`);
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Model Catalog &amp; 1-Click Live Tool-Calling Probe
          </h2>
          <p className="text-xs text-muted-foreground">
            Probes run on <code className="font-mono text-[11px]">apps/agent-api</code>{" "}
            verifying HTTP 200 latency, JSON compliance, and{" "}
            <code className="font-mono text-[11px]">ui_act</code> client-tool schema validity.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={isPending || providers.length === 0}
          onClick={() => setShowAddForm((prev) => !prev)}
          className="mira-row gap-1.5 border-border bg-card text-xs"
        >
          <Plus className="size-3.5" aria-hidden="true" />
          <span>Add Model</span>
        </Button>
      </div>

      {showAddForm ? (
        <form
          onSubmit={handleAddModel}
          className="grid grid-cols-1 gap-3 rounded-md border border-border bg-card p-3.5 sm:grid-cols-2 lg:grid-cols-3"
        >
          <div className="space-y-1">
            <label
              htmlFor="model-provider"
              className="text-[11px] font-medium text-foreground"
            >
              Provider
            </label>
            <select
              id="model-provider"
              value={providerId || providers[0]?.id || ""}
              onChange={(e) => setProviderId(e.target.value)}
              className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
            >
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.displayName} ({p.slug})
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label
              htmlFor="model-id-input"
              className="text-[11px] font-medium text-foreground"
            >
              Provider Model ID
            </label>
            <Input
              id="model-id-input"
              required
              placeholder="qwen/qwen3.8-27b"
              value={modelId}
              onChange={(e) => setModelId(e.target.value)}
              className="h-9 font-mono text-xs"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="model-display-name"
              className="text-[11px] font-medium text-foreground"
            >
              Display Name
            </label>
            <Input
              id="model-display-name"
              required
              placeholder="Qwen 3.8 27B"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="h-9 text-xs"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="model-ctx"
              className="text-[11px] font-medium text-foreground"
            >
              Context Window
            </label>
            <Input
              id="model-ctx"
              type="number"
              min={256}
              value={contextWindow}
              onChange={(e) => setContextWindow(e.target.value)}
              className="mono-tabular h-9 text-xs"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="model-max-out"
              className="text-[11px] font-medium text-foreground"
            >
              Max Output Tokens
            </label>
            <Input
              id="model-max-out"
              type="number"
              min={16}
              value={maxOutputTokens}
              onChange={(e) => setMaxOutputTokens(e.target.value)}
              className="mono-tabular h-9 text-xs"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="model-tpm-cap"
              className="text-[11px] font-medium text-foreground"
            >
              Effective TPM Cap (optional)
            </label>
            <Input
              id="model-tpm-cap"
              type="number"
              min={1}
              placeholder="8000"
              value={effectiveTpmCap}
              onChange={(e) => setEffectiveTpmCap(e.target.value)}
              className="mono-tabular h-9 text-xs"
            />
          </div>

          <div className="flex flex-wrap items-center gap-4 text-xs sm:col-span-2 lg:col-span-3">
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={supportsTools}
                onChange={(e) => setSupportsTools(e.target.checked)}
              />
              <span>Supports Tool Calling</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={supportsStructuredOutput}
                onChange={(e) => setSupportsStructuredOutput(e.target.checked)}
              />
              <span>Structured JSON</span>
            </label>
            <label className="inline-flex items-center gap-1.5">
              <input
                type="checkbox"
                checked={logsPromptsForTraining}
                onChange={(e) => setLogsPromptsForTraining(e.target.checked)}
              />
              <span>Logs Prompts for Training (Restricted)</span>
            </label>
          </div>

          <div className="flex items-center justify-end gap-2 sm:col-span-2 lg:col-span-3">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setShowAddForm(false)}
              className="mira-row text-xs"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={isPending}
              className="mira-row text-xs"
            >
              Save Model
            </Button>
          </div>
        </form>
      ) : null}

      <div className="divide-y divide-border rounded-md border border-border bg-card">
        {models.length === 0 ? (
          <p className="p-6 text-center text-xs text-muted-foreground">
            No models registered yet.
          </p>
        ) : (
          models.map((model) => {
            const provider = providersById.get(model.providerId);
            const liveProbe = latestProbes[model.id];
            const isProbing = probingModelId === model.id;

            return (
              <div
                key={model.id}
                className="flex flex-col gap-2.5 px-3.5 py-3 lg:flex-row lg:items-center lg:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium text-foreground">
                      {model.displayName}
                    </span>
                    <Badge
                      variant="outline"
                      className="border-border text-[10px] font-normal text-muted-foreground"
                    >
                      {provider?.displayName ?? "Unknown"}
                    </Badge>
                    <Badge
                      variant="outline"
                      className={cn(
                        "mono-tabular text-[10px]",
                        PROBE_BADGE_STYLES[model.lastProbeStatus]
                      )}
                    >
                      {PROBE_LABELS[model.lastProbeStatus]}
                      {model.lastProbeLatencyMs
                        ? ` · ${model.lastProbeLatencyMs}ms`
                        : ""}
                    </Badge>
                    {model.supportsTools ? (
                      <Badge
                        variant="outline"
                        className="gap-1 border-border text-[10px] font-normal text-foreground"
                      >
                        <Wrench className="size-2.5" aria-hidden="true" />
                        <span>Tools</span>
                      </Badge>
                    ) : (
                      <Badge
                        variant="outline"
                        className="border-border bg-muted text-[10px] font-normal text-muted-foreground"
                      >
                        No Tools
                      </Badge>
                    )}
                    {model.logsPromptsForTraining ? (
                      <Badge
                        variant="outline"
                        className="border-reminder/40 bg-reminder/10 text-[10px] text-reminder"
                      >
                        Logs Prompts
                      </Badge>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-muted-foreground">
                    <span>{model.modelId}</span>
                    <span className="mono-tabular">
                      ctx {model.contextWindow.toLocaleString()}
                    </span>
                    <span className="mono-tabular">
                      out {model.maxOutputTokens.toLocaleString()}
                    </span>
                    <span className="mono-tabular">
                      TPM cap:{" "}
                      {model.effectiveTpmCap
                        ? model.effectiveTpmCap.toLocaleString()
                        : "unbounded"}
                    </span>
                  </div>
                  {liveProbe ? (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5 text-[11px]">
                      <span className="inline-flex items-center gap-1 text-muted-foreground">
                        {liveProbe.httpOk ? (
                          <CheckCircle2 className="size-3 text-done" />
                        ) : (
                          <XCircle className="size-3 text-overdue" />
                        )}
                        HTTP 200
                      </span>
                      <span className="inline-flex items-center gap-1 text-muted-foreground">
                        {liveProbe.structuredJsonOk ? (
                          <CheckCircle2 className="size-3 text-done" />
                        ) : (
                          <XCircle className="size-3 text-reminder" />
                        )}
                        JSON
                      </span>
                      <span className="inline-flex items-center gap-1 text-muted-foreground">
                        {liveProbe.toolCallingOk ? (
                          <CheckCircle2 className="size-3 text-done" />
                        ) : (
                          <XCircle className="size-3 text-reminder" />
                        )}
                        Tool Call
                      </span>
                      <span className="inline-flex items-center gap-1 text-muted-foreground">
                        {liveProbe.clientToolSchemaOk ? (
                          <CheckCircle2 className="size-3 text-done" />
                        ) : (
                          <XCircle className="size-3 text-reminder" />
                        )}
                        ui_act Schema
                      </span>
                      {liveProbe.errorSummary ? (
                        <span className="text-overdue">
                          {liveProbe.errorSummary}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={isPending || isProbing}
                    onClick={() => handleProbe(model)}
                    className="mira-row gap-1.5 border-border bg-background text-xs"
                  >
                    {isProbing ? (
                      <Loader2
                        className="size-3 animate-spin"
                        aria-hidden="true"
                      />
                    ) : (
                      <Activity className="size-3" aria-hidden="true" />
                    )}
                    <span>Probe Model</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={isPending}
                    onClick={() => handleTogglePromptLogging(model)}
                    className="mira-row px-2 text-xs text-muted-foreground hover:text-foreground"
                  >
                    {model.logsPromptsForTraining
                      ? "Clear Log Tag"
                      : "Tag Logging"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={isPending}
                    onClick={() => handleToggleEnabled(model)}
                    className="mira-row px-2 text-xs text-muted-foreground hover:text-foreground"
                  >
                    {model.isEnabled ? "Disable" : "Enable"}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={isPending}
                    onClick={() => handleDelete(model)}
                    aria-label={`Delete model ${model.displayName}`}
                    className="mira-row px-2 text-xs text-muted-foreground hover:text-overdue"
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
