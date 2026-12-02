"use client";

import { useState, useTransition } from "react";
import { KeyRound, Plus, Power, RotateCw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type {
  AdminCredentialScope,
  AiAdapterType,
  AiCredentialSummary,
} from "@repo/contracts";
import type { AiProviderRecord } from "@repo/db/schema";
import {
  adminCreateAiCredentialAction,
  adminCreateAiProviderAction,
  adminDeleteAiCredentialAction,
  adminDeleteAiProviderAction,
  adminUpdateAiCredentialAction,
  adminUpdateAiProviderAction,
} from "@/actions/admin-ai";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

interface ProvidersCredentialsTabProps {
  providers: AiProviderRecord[];
  credentials: AiCredentialSummary[];
  vaultConfigured: boolean;
  onMutated: () => Promise<void>;
}

const ADAPTER_OPTIONS: ReadonlyArray<{ value: AiAdapterType; label: string }> = [
  { value: "groq", label: "Groq (@ai-sdk/groq)" },
  { value: "google", label: "Google Gemini (@ai-sdk/google)" },
  {
    value: "openai_compatible",
    label: "OpenAI-Compatible (NIM / OpenRouter / Mistral / Cerebras)",
  },
];

function parseOptionalInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function ProvidersCredentialsTab({
  providers,
  credentials,
  vaultConfigured,
  onMutated,
}: ProvidersCredentialsTabProps) {
  const [isPending, startTransition] = useTransition();

  // Add Provider form state
  const [showAddProvider, setShowAddProvider] = useState(false);
  const [slug, setSlug] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [adapterType, setAdapterType] =
    useState<AiAdapterType>("openai_compatible");
  const [baseUrl, setBaseUrl] = useState("");

  // Add Credential form state per provider
  const [addingCredFor, setAddingCredFor] = useState<string | null>(null);
  const [credLabel, setCredLabel] = useState("");
  const [credScope, setCredScope] =
    useState<AdminCredentialScope>("platform_free");
  const [credApiKey, setCredApiKey] = useState("");
  const [credWeight, setCredWeight] = useState("100");
  const [credRpm, setCredRpm] = useState("");
  const [credTpm, setCredTpm] = useState("");

  // Rotate key inline state
  const [rotatingCredId, setRotatingCredId] = useState<string | null>(null);
  const [rotateApiKey, setRotateApiKey] = useState("");

  const handleCreateProvider = (e: React.FormEvent) => {
    e.preventDefault();
    startTransition(async () => {
      const res = await adminCreateAiProviderAction({
        slug: slug.trim().toLowerCase(),
        displayName: displayName.trim(),
        adapterType,
        baseUrl: baseUrl.trim(),
        isEnabled: true,
      });
      if (!res.ok) {
        toast.error(res.error.message);
        return;
      }
      setSlug("");
      setDisplayName("");
      setBaseUrl("");
      setShowAddProvider(false);
      await onMutated();
      toast.success(`Provider "${res.data.displayName}" created.`);
    });
  };

  const handleToggleProvider = (provider: AiProviderRecord) => {
    startTransition(async () => {
      const res = await adminUpdateAiProviderAction({
        id: provider.id,
        isEnabled: !provider.isEnabled,
      });
      if (!res.ok) return void toast.error(res.error.message);
      await onMutated();
      toast.success(
        `${provider.displayName} ${res.data.isEnabled ? "enabled" : "disabled"}.`
      );
    });
  };

  const handleDeleteProvider = (provider: AiProviderRecord) => {
    startTransition(async () => {
      const res = await adminDeleteAiProviderAction({ id: provider.id });
      if (!res.ok) return void toast.error(res.error.message);
      await onMutated();
      toast.success(`Deleted provider "${provider.displayName}".`);
    });
  };

  const handleCreateCredential = (e: React.FormEvent, providerId: string) => {
    e.preventDefault();
    startTransition(async () => {
      const res = await adminCreateAiCredentialAction({
        providerId,
        label: credLabel.trim(),
        scope: credScope,
        apiKey: credApiKey.trim(),
        weight: Number.parseInt(credWeight, 10) || 100,
        rpmLimit: parseOptionalInt(credRpm),
        tpmLimit: parseOptionalInt(credTpm),
        isEnabled: true,
      });
      if (!res.ok) return void toast.error(res.error.message);
      setCredLabel("");
      setCredApiKey("");
      setCredWeight("100");
      setCredRpm("");
      setCredTpm("");
      setAddingCredFor(null);
      await onMutated();
      toast.success(
        `Encrypted credential slot "${res.data.label}" (••••${res.data.keyLast4}) saved.`
      );
    });
  };

  const handleToggleCredential = (cred: AiCredentialSummary) => {
    startTransition(async () => {
      const res = await adminUpdateAiCredentialAction({
        id: cred.id,
        isEnabled: !cred.isEnabled,
      });
      if (!res.ok) return void toast.error(res.error.message);
      await onMutated();
      toast.success(
        `Slot "${cred.label}" ${res.data.isEnabled ? "enabled" : "disabled"}.`
      );
    });
  };

  const handleRotateKey = (cred: AiCredentialSummary) => {
    if (!rotateApiKey.trim()) return;
    startTransition(async () => {
      const res = await adminUpdateAiCredentialAction({
        id: cred.id,
        apiKey: rotateApiKey.trim(),
      });
      if (!res.ok) return void toast.error(res.error.message);
      setRotateApiKey("");
      setRotatingCredId(null);
      await onMutated();
      toast.success(
        `Rotated encrypted key for "${cred.label}" (now ••••${res.data.keyLast4}).`
      );
    });
  };

  const handleDeleteCredential = (cred: AiCredentialSummary) => {
    startTransition(async () => {
      const res = await adminDeleteAiCredentialAction({ id: cred.id });
      if (!res.ok) return void toast.error(res.error.message);
      await onMutated();
      toast.success(`Removed credential slot "${cred.label}".`);
    });
  };

  return (
    <div className="space-y-4">
      {!vaultConfigured ? (
        <div className="rounded-md border border-reminder/40 bg-reminder/10 px-3 py-2.5 text-xs text-foreground">
          <p className="font-medium text-reminder">
            AES-256-GCM master key not detected
          </p>
          <p className="mt-0.5 text-muted-foreground">
            Set{" "}
            <code className="font-mono text-[11px]">
              AI_SECRETS_ENCRYPTION_KEY
            </code>{" "}
            (32-byte hex or base64) in both Vercel and VPS environments before
            saving encrypted provider credentials.
          </p>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            Registered Providers &amp; 1-to-Many Encrypted Credential Slots
          </h2>
          <p className="text-xs text-muted-foreground">
            API keys are encrypted with AES-256-GCM before persisting to Turso;
            plaintext keys are never returned after save.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={isPending}
          onClick={() => setShowAddProvider((prev) => !prev)}
          className="mira-row gap-1.5 border-border bg-card text-xs"
        >
          <Plus className="size-3.5" aria-hidden="true" />
          <span>Add Provider</span>
        </Button>
      </div>

      {showAddProvider ? (
        <form
          onSubmit={handleCreateProvider}
          className="grid grid-cols-1 gap-3 rounded-md border border-border bg-card p-3.5 md:grid-cols-2"
        >
          <div className="space-y-1">
            <label
              htmlFor="provider-slug"
              className="text-[11px] font-medium text-foreground"
            >
              Slug
            </label>
            <Input
              id="provider-slug"
              required
              placeholder="mistral"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              className="h-9 text-xs font-mono"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="provider-display-name"
              className="text-[11px] font-medium text-foreground"
            >
              Display Name
            </label>
            <Input
              id="provider-display-name"
              required
              placeholder="Mistral AI"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="h-9 text-xs"
            />
          </div>
          <div className="space-y-1">
            <label
              htmlFor="provider-adapter"
              className="text-[11px] font-medium text-foreground"
            >
              Adapter Type
            </label>
            <select
              id="provider-adapter"
              value={adapterType}
              onChange={(e) => setAdapterType(e.target.value as AiAdapterType)}
              className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            >
              {ADAPTER_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label
              htmlFor="provider-base-url"
              className="text-[11px] font-medium text-foreground"
            >
              Base URL
            </label>
            <Input
              id="provider-base-url"
              required
              type="url"
              placeholder="https://api.mistral.ai/v1"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              className="h-9 text-xs font-mono"
            />
          </div>
          <div className="flex items-center justify-end gap-2 md:col-span-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => setShowAddProvider(false)}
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
              Save Provider
            </Button>
          </div>
        </form>
      ) : null}

      {providers.length === 0 ? (
        <div className="rounded-md border border-dashed border-border bg-card/50 p-6 text-center text-xs text-muted-foreground">
          No AI providers registered yet. Click{" "}
          <strong className="font-medium text-foreground">
            Seed Default Templates
          </strong>{" "}
          above to populate Groq, NVIDIA NIM, OpenRouter, and Google Gemini.
        </div>
      ) : (
        <div className="space-y-3">
          {providers.map((provider) => {
            const providerCreds = credentials.filter(
              (c) => c.providerId === provider.id
            );
            const isAddingHere = addingCredFor === provider.id;

            return (
              <section
                key={provider.id}
                className="rounded-md border border-border bg-card"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold text-foreground">
                        {provider.displayName}
                      </h3>
                      <Badge
                        variant="outline"
                        className="mono-tabular border-border text-[10px] font-normal text-muted-foreground"
                      >
                        {provider.slug}
                      </Badge>
                      <Badge
                        variant="outline"
                        className="border-collab/35 bg-collab/10 text-[10px] font-normal text-collab"
                      >
                        {provider.adapterType}
                      </Badge>
                      <Badge
                        variant="outline"
                        className={cn(
                          "text-[10px]",
                          provider.isEnabled
                            ? "border-done/40 bg-done/10 text-done"
                            : "border-border bg-muted text-muted-foreground"
                        )}
                      >
                        {provider.isEnabled ? "Enabled" : "Disabled"}
                      </Badge>
                    </div>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                      {provider.baseUrl}
                    </p>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={isPending}
                      onClick={() =>
                        setAddingCredFor(isAddingHere ? null : provider.id)
                      }
                      className="mira-row gap-1 border-border bg-background text-xs"
                    >
                      <KeyRound className="size-3" aria-hidden="true" />
                      <span>Add Key Slot</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={isPending}
                      onClick={() => handleToggleProvider(provider)}
                      aria-label={`${provider.isEnabled ? "Disable" : "Enable"} ${provider.displayName}`}
                      className="mira-row px-2 text-xs text-muted-foreground hover:text-foreground"
                    >
                      <Power className="size-3.5" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={isPending}
                      onClick={() => handleDeleteProvider(provider)}
                      aria-label={`Delete ${provider.displayName}`}
                      className="mira-row px-2 text-xs text-muted-foreground hover:text-overdue"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </div>

                {isAddingHere ? (
                  <form
                    onSubmit={(e) => handleCreateCredential(e, provider.id)}
                    className="grid grid-cols-1 gap-2.5 border-b border-border bg-muted/30 p-3.5 sm:grid-cols-2 lg:grid-cols-3"
                  >
                    <div className="space-y-1">
                      <label
                        htmlFor={`cred-label-${provider.id}`}
                        className="text-[11px] font-medium text-foreground"
                      >
                        Slot Label
                      </label>
                      <Input
                        id={`cred-label-${provider.id}`}
                        required
                        placeholder="Groq Free Key #1"
                        value={credLabel}
                        onChange={(e) => setCredLabel(e.target.value)}
                        className="h-9 text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor={`cred-scope-${provider.id}`}
                        className="text-[11px] font-medium text-foreground"
                      >
                        Billing Scope
                      </label>
                      <select
                        id={`cred-scope-${provider.id}`}
                        value={credScope}
                        onChange={(e) =>
                          setCredScope(e.target.value as AdminCredentialScope)
                        }
                        className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        <option value="platform_free">
                          platform_free (Preferred)
                        </option>
                        <option value="platform_paid">
                          platform_paid (Overflow)
                        </option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor={`cred-apikey-${provider.id}`}
                        className="text-[11px] font-medium text-foreground"
                      >
                        API Key (Encrypted at Rest)
                      </label>
                      <Input
                        id={`cred-apikey-${provider.id}`}
                        data-agent-secret
                        required
                        type="password"
                        autoComplete="off"
                        placeholder="gsk_... or nvapi-..."
                        value={credApiKey}
                        onChange={(e) => setCredApiKey(e.target.value)}
                        className="h-9 font-mono text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor={`cred-weight-${provider.id}`}
                        className="text-[11px] font-medium text-foreground"
                      >
                        Weight
                      </label>
                      <Input
                        id={`cred-weight-${provider.id}`}
                        type="number"
                        min={1}
                        max={10000}
                        value={credWeight}
                        onChange={(e) => setCredWeight(e.target.value)}
                        className="mono-tabular h-9 text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor={`cred-rpm-${provider.id}`}
                        className="text-[11px] font-medium text-foreground"
                      >
                        RPM Limit (optional)
                      </label>
                      <Input
                        id={`cred-rpm-${provider.id}`}
                        type="number"
                        min={1}
                        placeholder="30"
                        value={credRpm}
                        onChange={(e) => setCredRpm(e.target.value)}
                        className="mono-tabular h-9 text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label
                        htmlFor={`cred-tpm-${provider.id}`}
                        className="text-[11px] font-medium text-foreground"
                      >
                        TPM Limit (optional)
                      </label>
                      <Input
                        id={`cred-tpm-${provider.id}`}
                        type="number"
                        min={1}
                        placeholder="8000"
                        value={credTpm}
                        onChange={(e) => setCredTpm(e.target.value)}
                        className="mono-tabular h-9 text-xs"
                      />
                    </div>
                    <div className="flex items-center justify-end gap-2 sm:col-span-2 lg:col-span-3">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => setAddingCredFor(null)}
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
                        Encrypt &amp; Save Slot
                      </Button>
                    </div>
                  </form>
                ) : null}

                <div className="divide-y divide-border">
                  {providerCreds.length === 0 ? (
                    <p className="px-3.5 py-3 text-xs text-muted-foreground">
                      No encrypted credential slots configured for{" "}
                      {provider.displayName}.
                    </p>
                  ) : (
                    providerCreds.map((cred) => (
                      <div
                        key={cred.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs"
                      >
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="font-medium text-foreground">
                            {cred.label}
                          </span>
                          <code className="mono-tabular rounded border border-border bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                            ••••{cred.keyLast4}
                          </code>
                          <Badge
                            variant="outline"
                            className={cn(
                              "text-[10px]",
                              cred.scope === "platform_free"
                                ? "border-done/40 bg-done/10 text-done"
                                : "border-reminder/40 bg-reminder/10 text-reminder"
                            )}
                          >
                            {cred.scope}
                          </Badge>
                          <span className="mono-tabular text-[11px] text-muted-foreground">
                            w:{cred.weight}
                            {cred.rpmLimit ? ` · ${cred.rpmLimit} RPM` : ""}
                            {cred.tpmLimit
                              ? ` · ${cred.tpmLimit.toLocaleString()} TPM`
                              : ""}
                          </span>
                          {!cred.isEnabled ? (
                            <Badge
                              variant="outline"
                              className="border-border bg-muted text-[10px] text-muted-foreground"
                            >
                              Paused
                            </Badge>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {rotatingCredId === cred.id ? (
                            <div className="flex items-center gap-1.5">
                              <Input
                                data-agent-secret
                                type="password"
                                autoComplete="off"
                                aria-label={`New API key for ${cred.label}`}
                                placeholder="New API key"
                                value={rotateApiKey}
                                onChange={(e) => setRotateApiKey(e.target.value)}
                                className="h-8 w-44 font-mono text-xs"
                              />
                              <Button
                                type="button"
                                size="sm"
                                disabled={isPending || !rotateApiKey.trim()}
                                onClick={() => handleRotateKey(cred)}
                                className="h-8 text-xs"
                              >
                                Save
                              </Button>
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                  setRotatingCredId(null);
                                  setRotateApiKey("");
                                }}
                                className="h-8 text-xs"
                              >
                                Cancel
                              </Button>
                            </div>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={isPending}
                              onClick={() => setRotatingCredId(cred.id)}
                              className="mira-row gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                            >
                              <RotateCw className="size-3" aria-hidden="true" />
                              <span>Rotate</span>
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={isPending}
                            onClick={() => handleToggleCredential(cred)}
                            className="mira-row px-2 text-xs text-muted-foreground hover:text-foreground"
                          >
                            {cred.isEnabled ? "Pause" : "Resume"}
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={isPending}
                            onClick={() => handleDeleteCredential(cred)}
                            aria-label={`Delete credential ${cred.label}`}
                            className="mira-row px-2 text-xs text-muted-foreground hover:text-overdue"
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                          </Button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
