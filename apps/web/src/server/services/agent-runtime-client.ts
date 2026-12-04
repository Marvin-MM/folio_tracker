import {
  CircuitBreakersSnapshotSchema,
  ProbeModelResultSchema,
  type CircuitBreakersSnapshot,
  type ProbeModelRequest,
  type ProbeModelResult,
  type ResetCircuitBreakerRequest,
} from "@repo/contracts";
import { signAgentJwt } from "@/server/security/agent-jwt";
import { after } from "next/server";
import type { WorkspaceEmbeddingEntityType } from "@repo/contracts";

const RUNTIME_TIMEOUT_MS = 25_000;
const CACHE_BUST_TIMEOUT_MS = 3_500;

export function resolveAgentApiBaseUrl(): string | null {
  const raw =
    process.env.AGENT_API_INTERNAL_URL?.trim() ||
    process.env.NEXT_PUBLIC_AGENT_API_URL?.trim() ||
    "";
  if (!raw) return null;
  return raw.replace(/\/+$/, "");
}

export function refreshAgentIndex(
  userId: string, entityType: WorkspaceEmbeddingEntityType, entityId: string, operation: "upsert" | "delete" = "upsert",
) {
  const baseUrl = resolveAgentApiBaseUrl();
  const secret = process.env.AGENT_INTERNAL_SECRET?.trim();
  if (!baseUrl || !secret) return;
  try {
    after(async () => {
      try {
        const response = await fetch(`${baseUrl}/v1/internal/index`, {
          method: "POST",
          headers: { "x-agent-internal-secret": secret, "content-type": "application/json" },
          body: JSON.stringify({ userId, entityType, entityId, operation }),
          cache: "no-store",
          signal: AbortSignal.timeout(12_000),
        });
        if (!response.ok) console.warn("Agent index refresh failed.", { entityType, status: response.status });
      } catch {
        console.warn("Agent index refresh could not reach the runtime.", { entityType });
      }
    });
  } catch {
    console.warn("Agent index refresh could not be scheduled.", { entityType });
  }
}

export interface AgentRuntimeAdminActor {
  readonly userId: string;
  readonly timezone: string;
}

export interface LiveCircuitBreakerFetchResult {
  readonly reachable: boolean;
  readonly snapshot: CircuitBreakersSnapshot | null;
  readonly error?: string;
}

/**
 * Best-effort post-commit cache invalidation to `apps/agent-api` (`POST /v1/internal/cache-bust`).
 * Never throws so database mutations remain durable even if the VPS runtime is restarting.
 */
export async function bustAgentRuntimeCache(): Promise<{
  busted: boolean;
  error?: string;
}> {
  const baseUrl = resolveAgentApiBaseUrl();
  const internalSecret = process.env.AGENT_INTERNAL_SECRET?.trim();
  if (!baseUrl || !internalSecret) {
    return {
      busted: false,
      error: "Agent runtime URL or AGENT_INTERNAL_SECRET is not configured.",
    };
  }

  try {
    const response = await fetch(`${baseUrl}/v1/internal/cache-bust`, {
      method: "POST",
      headers: {
        "x-agent-internal-secret": internalSecret,
      },
      signal: AbortSignal.timeout(CACHE_BUST_TIMEOUT_MS),
      cache: "no-store",
    });

    if (!response.ok) {
      return {
        busted: false,
        error: `Agent runtime returned HTTP ${response.status}.`,
      };
    }

    return { busted: true };
  } catch (error) {
    return {
      busted: false,
      error:
        error instanceof Error
          ? error.message
          : "Unable to reach agent runtime.",
    };
  }
}

async function mintAdminRuntimeToken(actor: AgentRuntimeAdminActor) {
  return signAgentJwt({
    userId: actor.userId,
    role: "admin",
    timezone: actor.timezone || "UTC",
  });
}

export async function probeAgentModel(
  actor: AgentRuntimeAdminActor,
  payload: ProbeModelRequest
): Promise<ProbeModelResult> {
  const baseUrl = resolveAgentApiBaseUrl();
  if (!baseUrl) {
    throw new Error(
      "Agent runtime URL (AGENT_API_INTERNAL_URL or NEXT_PUBLIC_AGENT_API_URL) is not configured."
    );
  }

  const { token } = await mintAdminRuntimeToken(actor);
  const response = await fetch(`${baseUrl}/v1/admin/probe-model`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(RUNTIME_TIMEOUT_MS),
    cache: "no-store",
  });

  const body = (await response.json().catch(() => null)) as {
    ok?: boolean;
    result?: unknown;
    error?: { message?: string };
  } | null;

  if (!response.ok || !body?.ok) {
    throw new Error(
      body?.error?.message ??
        `Model probe request failed with HTTP ${response.status}.`
    );
  }

  return ProbeModelResultSchema.parse(body.result);
}

export async function fetchAgentCircuitBreakers(
  actor: AgentRuntimeAdminActor
): Promise<LiveCircuitBreakerFetchResult> {
  const baseUrl = resolveAgentApiBaseUrl();
  if (!baseUrl) {
    return {
      reachable: false,
      snapshot: null,
      error: "Agent runtime URL is not configured.",
    };
  }

  try {
    const { token } = await mintAdminRuntimeToken(actor);
    const response = await fetch(`${baseUrl}/v1/admin/circuit-breakers`, {
      method: "GET",
      headers: {
        authorization: `Bearer ${token}`,
      },
      signal: AbortSignal.timeout(4_000),
      cache: "no-store",
    });

    if (!response.ok) {
      return {
        reachable: false,
        snapshot: null,
        error: `Agent runtime returned HTTP ${response.status}.`,
      };
    }

    const body = (await response.json()) as {
      ok?: boolean;
      snapshot?: unknown;
    };
    const parsed = CircuitBreakersSnapshotSchema.safeParse(body.snapshot);
    if (!parsed.success) {
      return {
        reachable: false,
        snapshot: null,
        error: "Malformed circuit-breaker payload from agent runtime.",
      };
    }

    return {
      reachable: true,
      snapshot: parsed.data,
    };
  } catch (error) {
    return {
      reachable: false,
      snapshot: null,
      error:
        error instanceof Error
          ? error.message
          : "Agent runtime is currently unreachable.",
    };
  }
}

export async function resetAgentCircuitBreakers(
  actor: AgentRuntimeAdminActor,
  payload: ResetCircuitBreakerRequest
): Promise<{ clearedCount: number }> {
  const baseUrl = resolveAgentApiBaseUrl();
  if (!baseUrl) {
    throw new Error("Agent runtime URL is not configured.");
  }

  const { token } = await mintAdminRuntimeToken(actor);
  const response = await fetch(`${baseUrl}/v1/admin/circuit-breakers/reset`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8_000),
    cache: "no-store",
  });

  const body = (await response.json().catch(() => null)) as {
    ok?: boolean;
    result?: { clearedCount?: number };
    error?: { message?: string };
  } | null;

  if (!response.ok || !body?.ok) {
    throw new Error(
      body?.error?.message ??
        `Circuit-breaker reset failed with HTTP ${response.status}.`
    );
  }

  return {
    clearedCount: Number(body.result?.clearedCount ?? 0),
  };
}
