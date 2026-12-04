"use client";

import { useCallback, useState, useTransition } from "react";
import {
  Cpu,
  Gauge,
  GitBranch,
  KeyRound,
  RefreshCw,
  Sparkles,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import type { ProbeModelResult } from "@repo/contracts";
import {
  adminBustAgentCacheAction,
  adminImportEnvCredentialsAction,
  adminSeedAiDefaultsAction,
} from "@/actions/admin-ai";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ViewHeader } from "@/components/workspace/view-header";
import { cn } from "@/lib/utils";
import { ModelCatalogTab } from "./model-catalog-tab";
import { ProvidersCredentialsTab } from "./providers-credentials-tab";
import { QuotasTelemetryTab } from "./quotas-telemetry-tab";
import { RoutingMatrixTab } from "./routing-matrix-tab";
import type { AdminAiControlPlanePayload, LatestProbeMap } from "./types";

type AiControlPlaneTab = "providers" | "models" | "routing" | "quotas";

interface AiControlPlaneViewProps {
  initialData: AdminAiControlPlanePayload;
  vaultConfigured: boolean;
}

export function AiControlPlaneView({
  initialData,
  vaultConfigured,
}: AiControlPlaneViewProps) {
  const [activeTab, setActiveTab] = useState<AiControlPlaneTab>("providers");
  const [data, setData] = useState<AdminAiControlPlanePayload>(initialData);
  const [latestProbes, setLatestProbes] = useState<LatestProbeMap>({});
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isPending, startTransition] = useTransition();

  const refreshAll = useCallback(async () => {
    setIsRefreshing(true);
    try {
      const response = await fetch("/api/admin/ai", {
        method: "GET",
        cache: "no-store",
      });
      if (!response.ok) return;
      const body = (await response.json()) as {
        ok?: boolean;
        data?: AdminAiControlPlanePayload;
      };
      if (body.ok && body.data) {
        setData(body.data);
      }
    } finally {
      setIsRefreshing(false);
    }
  }, []);

  const handleSeedDefaults = () => {
    startTransition(async () => {
      const res = await adminSeedAiDefaultsAction();
      if (!res.ok) return void toast.error(res.error.message);
      await refreshAll();
      toast.success(
        `Seeded ${res.data.providersCreated} providers, ${res.data.modelsCreated} models, and ${res.data.routingRulesCreated} routing rules.`
      );
    });
  };

  const handleImportEnvKeys = () => {
    startTransition(async () => {
      const res = await adminImportEnvCredentialsAction();
      if (!res.ok) return void toast.error(res.error.message);
      await refreshAll();
      toast.success(
        `Env import: ${res.data.createdCount} created, ${res.data.updatedCount} updated, ${res.data.unchangedCount} unchanged.`
      );
    });
  };

  const handleBustCache = () => {
    startTransition(async () => {
      const res = await adminBustAgentCacheAction();
      if (!res.ok) return void toast.error(res.error.message);
      await refreshAll();
      toast.success("Busted apps/agent-api 30s provider cache.");
    });
  };

  const handleProbeCompleted = (result: ProbeModelResult) => {
    setLatestProbes((prev) => ({
      ...prev,
      [result.modelRowId]: result,
    }));
  };

  const activeCooldownCount = data.runtime.snapshot?.cooldowns.length ?? 0;

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-background">
      <ViewHeader
        title="AI Control Plane"
        subtitle="Encrypted providers, live tool probes, smart routing chains, and fair-usage quotas"
        actions={
          <div className="flex items-center gap-1.5">
            <Badge
              variant="outline"
              className={cn(
                "hidden text-[10px] sm:inline-flex",
                data.runtime.reachable
                  ? "border-done/40 bg-done/10 text-done"
                  : "border-reminder/40 bg-reminder/10 text-reminder"
              )}
            >
              {data.runtime.reachable ? "VPS Online" : "VPS Offline"}
            </Badge>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isPending}
              onClick={handleSeedDefaults}
              aria-label="Seed Defaults"
              title="Seed Defaults"
              className="mira-row gap-1 border-border bg-card px-2.5 text-xs"
            >
              <Sparkles className="size-3" aria-hidden="true" />
              <span className="hidden sm:inline">Seed Defaults</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isPending || !vaultConfigured}
              onClick={handleImportEnvKeys}
              aria-label="Import Env Keys"
              title="Import Env Keys"
              className="mira-row gap-1 border-border bg-card px-2.5 text-xs"
            >
              <KeyRound className="size-3" aria-hidden="true" />
              <span className="hidden lg:inline">Import Env Keys</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isPending}
              onClick={handleBustCache}
              aria-label="Bust Cache"
              title="Bust Cache"
              className="mira-row gap-1 border-border bg-card px-2.5 text-xs"
            >
              <Zap className="size-3" aria-hidden="true" />
              <span className="hidden md:inline">Bust Cache</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={isRefreshing}
              onClick={() => void refreshAll()}
              aria-label="Refresh AI Control Plane"
              className="mira-row gap-1 border-border bg-card px-2 text-xs"
            >
              <RefreshCw
                className={cn("size-3", isRefreshing && "animate-spin")}
                aria-hidden="true"
              />
            </Button>
          </div>
        }
      />

      {/* Tabs Bar */}
      <div
        role="tablist"
        aria-label="AI Control Plane sections"
        className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border bg-background px-4 [scrollbar-width:none] md:px-6 [&::-webkit-scrollbar]:hidden"
      >
        {(
          [
            {
              id: "providers",
              label: "Providers & Credentials",
              icon: KeyRound,
              badge: data.credentials.length,
            },
            {
              id: "models",
              label: "Model Catalog & Probe",
              icon: Cpu,
              badge: data.models.length,
            },
            {
              id: "routing",
              label: "Auto-Routing Matrix",
              icon: GitBranch,
              badge: activeCooldownCount > 0 ? activeCooldownCount : undefined,
            },
            {
              id: "quotas",
              label: "Quotas & Telemetry",
              icon: Gauge,
            },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              id={`admin-ai-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`admin-ai-panel-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                "inline-flex min-h-10 shrink-0 items-center gap-1.5 border-b-2 px-2.5 text-xs font-medium transition-colors md:min-h-9",
                selected
                  ? "border-foreground text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              )}
            >
              <Icon className="size-3.5" aria-hidden="true" />
              <span>{tab.label}</span>
              {"badge" in tab && tab.badge !== undefined ? (
                <span className="mono-tabular rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                  {tab.badge}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {/* Tab Panels */}
      <div className="mx-auto w-full max-w-5xl flex-1 p-4 md:p-6">
        {activeTab === "providers" ? (
          <div
            id="admin-ai-panel-providers"
            role="tabpanel"
            aria-labelledby="admin-ai-tab-providers"
          >
            <ProvidersCredentialsTab
              providers={data.providers}
              credentials={data.credentials}
              vaultConfigured={vaultConfigured}
              onMutated={refreshAll}
            />
          </div>
        ) : null}

        {activeTab === "models" ? (
          <div
            id="admin-ai-panel-models"
            role="tabpanel"
            aria-labelledby="admin-ai-tab-models"
          >
            <ModelCatalogTab
              providers={data.providers}
              models={data.models}
              latestProbes={latestProbes}
              onProbeCompleted={handleProbeCompleted}
              onMutated={refreshAll}
            />
          </div>
        ) : null}

        {activeTab === "routing" ? (
          <div
            id="admin-ai-panel-routing"
            role="tabpanel"
            aria-labelledby="admin-ai-tab-routing"
          >
            <RoutingMatrixTab
              providers={data.providers}
              credentials={data.credentials}
              models={data.models}
              routingRules={data.routingRules}
              runtime={data.runtime}
              onMutated={refreshAll}
            />
          </div>
        ) : null}

        {activeTab === "quotas" ? (
          <div
            id="admin-ai-panel-quotas"
            role="tabpanel"
            aria-labelledby="admin-ai-tab-quotas"
          >
            <QuotasTelemetryTab
              quotaSettings={data.quotaSettings}
              usageTelemetry={data.usageTelemetry}
              runtime={data.runtime}
              onMutated={refreshAll}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}
