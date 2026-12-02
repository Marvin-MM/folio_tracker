import type {
  AiRuntimeTelemetryEntry,
  CircuitBreakerEntry,
} from "@repo/contracts";
import { getRedisBackend, type RedisBackend } from "@repo/core/providers/redis";
import type {
  CircuitBreakerPort,
  TelemetryMetricKind,
} from "../../../application/ports/outbound/circuit-breaker-port";
import type { CircuitBreakerCooldownRecord } from "../../../domain/entities/routing";
import {
  CIRCUIT_BREAKER_FAILURE_WINDOW_SECONDS,
  computeErrorCooldownSeconds,
} from "../../../domain/policies/rate-limit-policy";

const COOLDOWN_KEY_PREFIX = "llm:cooldown:";
const FAILURE_KEY_PREFIX = "llm:failures:";
const COOLDOWN_INDEX_KEY = "llm:cooldown:index";
const TELEMETRY_HASH_KEY = "llm:telemetry:v1";

interface StoredCooldownPayload {
  credentialId: string;
  modelId: string;
  reason: string;
  expiresAtMs: number;
}

function buildCooldownRedisKey(credentialId: string, modelId: string): string {
  return `${COOLDOWN_KEY_PREFIX}${credentialId}:${modelId}`;
}

function buildFailureRedisKey(credentialId: string, modelId: string): string {
  return `${FAILURE_KEY_PREFIX}${credentialId}:${modelId}`;
}

function buildTelemetryField(
  providerSlug: string,
  modelId: string,
  metric: TelemetryMetricKind
): string {
  return `${providerSlug}::${modelId}::${metric}`;
}

export class RedisCircuitBreakerAdapter implements CircuitBreakerPort {
  private readonly backend: RedisBackend;
  private readonly memoryCooldowns = new Map<string, StoredCooldownPayload>();
  private readonly memoryFailures = new Map<
    string,
    { count: number; expiresAtMs: number }
  >();
  private readonly memoryTelemetry = new Map<string, number>();

  constructor(backend: RedisBackend = getRedisBackend()) {
    this.backend = backend;
  }

  get backendKind(): "upstash" | "local_redis" | "memory" {
    return this.backend.kind;
  }

  private pruneExpiredMemory(nowMs: number): void {
    for (const [key, entry] of this.memoryCooldowns.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        this.memoryCooldowns.delete(key);
      }
    }
    for (const [key, entry] of this.memoryFailures.entries()) {
      if (entry.expiresAtMs <= nowMs) {
        this.memoryFailures.delete(key);
      }
    }
  }

  async setCooldown(params: {
    credentialId: string;
    modelId: string;
    ttlSeconds: number;
    reason: string;
  }): Promise<void> {
    const ttl = Math.max(1, Math.ceil(params.ttlSeconds));
    const expiresAtMs = Date.now() + ttl * 1000;
    const redisKey = buildCooldownRedisKey(params.credentialId, params.modelId);
    const payload: StoredCooldownPayload = {
      credentialId: params.credentialId,
      modelId: params.modelId,
      reason: params.reason,
      expiresAtMs,
    };

    // Always keep in-memory copy mirrored for resilient fallback
    this.memoryCooldowns.set(redisKey, payload);

    try {
      if (this.backend.kind === "upstash") {
        await this.backend.client.set(redisKey, JSON.stringify(payload), {
          ex: ttl,
        });
        await this.backend.client.sadd(COOLDOWN_INDEX_KEY, redisKey);
      } else if (this.backend.kind === "local_redis") {
        await this.backend.client.set(
          redisKey,
          JSON.stringify(payload),
          "EX",
          ttl
        );
        await this.backend.client.sadd(COOLDOWN_INDEX_KEY, redisKey);
      }
    } catch {
      // Graceful fallback to in-memory mirror if Redis temporarily drops
    }
  }

  async getActiveCooldowns(): Promise<CircuitBreakerCooldownRecord[]> {
    const now = Date.now();
    this.pruneExpiredMemory(now);

    const backend = this.backend;
    if (backend.kind === "memory") {
      return [...this.memoryCooldowns.values()].map((item) => ({
        credentialId: item.credentialId,
        modelId: item.modelId,
        reason: item.reason,
        expiresAtMs: item.expiresAtMs,
      }));
    }

    try {
      const indexedKeys =
        backend.kind === "upstash"
          ? await backend.client.smembers<string[]>(COOLDOWN_INDEX_KEY)
          : await backend.client.smembers(COOLDOWN_INDEX_KEY);

      if (!indexedKeys || indexedKeys.length === 0) {
        return [];
      }

      const staleKeys: string[] = [];
      const active: CircuitBreakerCooldownRecord[] = [];

      const rawValues =
        backend.kind === "upstash"
          ? await Promise.all(
              indexedKeys.map((key) => backend.client.get<unknown>(key))
            )
          : await backend.client.mget(...indexedKeys);

      for (let i = 0; i < indexedKeys.length; i += 1) {
        const key = indexedKeys[i]!;
        const raw = rawValues[i];
        if (!raw) {
          staleKeys.push(key);
          this.memoryCooldowns.delete(key);
          continue;
        }
        const parsed =
          typeof raw === "string"
            ? (JSON.parse(raw) as StoredCooldownPayload)
            : (raw as StoredCooldownPayload);
        if (parsed.expiresAtMs <= now) {
          staleKeys.push(key);
          this.memoryCooldowns.delete(key);
          continue;
        }
        active.push({
          credentialId: parsed.credentialId,
          modelId: parsed.modelId,
          reason: parsed.reason,
          expiresAtMs: parsed.expiresAtMs,
        });
      }

      if (staleKeys.length > 0) {
        if (backend.kind === "upstash") {
          await Promise.all(
            staleKeys.map((key) =>
              backend.client.srem(COOLDOWN_INDEX_KEY, key)
            )
          );
        } else {
          await backend.client.srem(COOLDOWN_INDEX_KEY, ...staleKeys);
        }
      }

      return active;
    } catch {
      return [...this.memoryCooldowns.values()].map((item) => ({
        credentialId: item.credentialId,
        modelId: item.modelId,
        reason: item.reason,
        expiresAtMs: item.expiresAtMs,
      }));
    }
  }

  private async incrementFailureCounter(
    credentialId: string,
    modelId: string
  ): Promise<number> {
    const key = buildFailureRedisKey(credentialId, modelId);
    const now = Date.now();
    this.pruneExpiredMemory(now);

    const existing = this.memoryFailures.get(key);
    const memCount =
      existing && existing.expiresAtMs > now ? existing.count + 1 : 1;
    this.memoryFailures.set(key, {
      count: memCount,
      expiresAtMs: now + CIRCUIT_BREAKER_FAILURE_WINDOW_SECONDS * 1000,
    });

    try {
      if (this.backend.kind === "upstash") {
        const nextCount = await this.backend.client.incr(key);
        if (nextCount === 1) {
          await this.backend.client.expire(
            key,
            CIRCUIT_BREAKER_FAILURE_WINDOW_SECONDS
          );
        }
        return nextCount;
      }
      if (this.backend.kind === "local_redis") {
        const nextCount = await this.backend.client.incr(key);
        if (nextCount === 1) {
          await this.backend.client.expire(
            key,
            CIRCUIT_BREAKER_FAILURE_WINDOW_SECONDS
          );
        }
        return nextCount;
      }
    } catch {
      // Fallback to in-memory counter
    }

    return memCount;
  }

  async recordFailure(params: {
    credentialId: string;
    modelId: string;
    providerSlug: string;
    statusCode?: number;
    retryAfterSec?: number | null;
  }): Promise<{ openedCircuit: boolean; cooldownSeconds: number }> {
    if (params.statusCode === 429) {
      await this.recordTelemetry(
        params.providerSlug,
        params.modelId,
        "rateLimit429s"
      );
    }

    const recentFailureCount = await this.incrementFailureCounter(
      params.credentialId,
      params.modelId
    );
    const decision = computeErrorCooldownSeconds({
      statusCode: params.statusCode,
      retryAfterSec: params.retryAfterSec,
      recentFailureCount,
    });

    if (decision.openCircuit) {
      await this.setCooldown({
        credentialId: params.credentialId,
        modelId: params.modelId,
        ttlSeconds: decision.ttlSeconds,
        reason: decision.reason,
      });
    }

    return {
      openedCircuit: decision.openCircuit,
      cooldownSeconds: decision.ttlSeconds,
    };
  }

  async resetCooldown(credentialId: string, modelId: string): Promise<boolean> {
    const key = buildCooldownRedisKey(credentialId, modelId);
    const failKey = buildFailureRedisKey(credentialId, modelId);
    const hadMemory = this.memoryCooldowns.delete(key);
    this.memoryFailures.delete(failKey);

    try {
      if (this.backend.kind === "upstash") {
        const deleted = await this.backend.client.del(key, failKey);
        await this.backend.client.srem(COOLDOWN_INDEX_KEY, key);
        return deleted > 0 || hadMemory;
      }
      if (this.backend.kind === "local_redis") {
        const deleted = await this.backend.client.del(key, failKey);
        await this.backend.client.srem(COOLDOWN_INDEX_KEY, key);
        return deleted > 0 || hadMemory;
      }
    } catch {
      // Handled via memory fallback
    }

    return hadMemory;
  }

  async resetAllCooldowns(): Promise<number> {
    const active = await this.getActiveCooldowns();
    let cleared = 0;
    for (const item of active) {
      const removed = await this.resetCooldown(item.credentialId, item.modelId);
      if (removed) cleared += 1;
    }
    this.memoryCooldowns.clear();
    this.memoryFailures.clear();
    return cleared;
  }

  async recordTelemetry(
    providerSlug: string,
    modelId: string,
    metric: TelemetryMetricKind
  ): Promise<void> {
    const field = buildTelemetryField(providerSlug, modelId, metric);
    this.memoryTelemetry.set(field, (this.memoryTelemetry.get(field) ?? 0) + 1);

    try {
      if (this.backend.kind === "upstash") {
        await this.backend.client.hincrby(TELEMETRY_HASH_KEY, field, 1);
      } else if (this.backend.kind === "local_redis") {
        await this.backend.client.hincrby(TELEMETRY_HASH_KEY, field, 1);
      }
    } catch {
      // Telemetry is best-effort
    }
  }

  private async readTelemetryEntries(): Promise<AiRuntimeTelemetryEntry[]> {
    let rawMap: Record<string, number> = {};

    if (this.backend.kind === "memory") {
      for (const [key, value] of this.memoryTelemetry.entries()) {
        rawMap[key] = value;
      }
    } else {
      try {
        const remote =
          this.backend.kind === "upstash"
            ? await this.backend.client.hgetall<Record<string, number>>(
                TELEMETRY_HASH_KEY
              )
            : await this.backend.client.hgetall(TELEMETRY_HASH_KEY);
        if (remote) {
          for (const [k, v] of Object.entries(remote)) {
            rawMap[k] = Number(v) || 0;
          }
        }
      } catch {
        rawMap = Object.fromEntries(this.memoryTelemetry.entries());
      }
    }

    const grouped = new Map<
      string,
      {
        providerSlug: string;
        modelId: string;
        requests: number;
        failovers: number;
        rateLimit429s: number;
        proactiveCooldowns: number;
      }
    >();

    for (const [field, value] of Object.entries(rawMap)) {
      const parts = field.split("::");
      if (parts.length !== 3) continue;
      const [providerSlug, modelId, metric] = parts as [
        string,
        string,
        TelemetryMetricKind,
      ];
      const composite = `${providerSlug}::${modelId}`;
      const existing = grouped.get(composite) ?? {
        providerSlug,
        modelId,
        requests: 0,
        failovers: 0,
        rateLimit429s: 0,
        proactiveCooldowns: 0,
      };
      if (metric in existing) {
        existing[metric] = value;
      }
      grouped.set(composite, existing);
    }

    return [...grouped.values()].sort((a, b) =>
      `${a.providerSlug}:${a.modelId}`.localeCompare(
        `${b.providerSlug}:${b.modelId}`
      )
    );
  }

  async getSnapshot(): Promise<{
    cooldowns: CircuitBreakerEntry[];
    telemetry: AiRuntimeTelemetryEntry[];
    backend: "upstash" | "local_redis" | "memory";
    timestampMs: number;
  }> {
    const now = Date.now();
    const [activeCooldowns, telemetry] = await Promise.all([
      this.getActiveCooldowns(),
      this.readTelemetryEntries(),
    ]);

    const cooldowns: CircuitBreakerEntry[] = activeCooldowns.map((item) => ({
      credentialId: item.credentialId,
      modelId: item.modelId,
      status: "cooldown",
      cooldownRemainingSec: Math.max(
        1,
        Math.ceil((item.expiresAtMs - now) / 1000)
      ),
      reason: item.reason,
      expiresAtMs: item.expiresAtMs,
    }));

    return {
      cooldowns,
      telemetry,
      backend: this.backend.kind,
      timestampMs: now,
    };
  }
}
