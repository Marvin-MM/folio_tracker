import { getRedisBackend, type RedisBackend } from "@repo/core/providers/redis";
import type { QuotaPort } from "../../../application/ports/outbound/quota-port";
import type {
  QuotaBucket,
  QuotaConsumptionResult,
} from "../../../domain/entities/routing";
import { QuotaExceededError } from "../../../domain/errors/agent-errors";

function computeUtcDayWindow(nowMs: number = Date.now()): {
  dayKey: string;
  resetAtMs: number;
  ttlSeconds: number;
} {
  const now = new Date(nowMs);
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, "0");
  const day = String(now.getUTCDate()).padStart(2, "0");
  const dayKey = `${year}-${month}-${day}`;
  const resetAtMs = Date.UTC(year, now.getUTCMonth(), now.getUTCDate() + 1);
  const ttlSeconds = Math.max(60, Math.ceil((resetAtMs - nowMs) / 1000));
  return { dayKey, resetAtMs, ttlSeconds };
}

function buildQuotaKey(userId: string, bucket: QuotaBucket, dayKey: string): string {
  return `ai:quota:${userId}:${bucket}:${dayKey}`;
}

export class RedisQuotaAdapter implements QuotaPort {
  private readonly backend: RedisBackend;
  private readonly memoryCounters = new Map<
    string,
    { count: number; resetAtMs: number }
  >();

  constructor(backend: RedisBackend = getRedisBackend()) {
    this.backend = backend;
  }

  private async readCount(key: string, nowMs: number): Promise<number> {
    const local = this.memoryCounters.get(key);
    if (local && local.resetAtMs <= nowMs) {
      this.memoryCounters.delete(key);
    }

    if (this.backend.kind === "memory") {
      return this.memoryCounters.get(key)?.count ?? 0;
    }

    try {
      const val =
        this.backend.kind === "upstash"
          ? await this.backend.client.get<number | string>(key)
          : await this.backend.client.get(key);
      return Number(val ?? 0) || 0;
    } catch {
      return this.memoryCounters.get(key)?.count ?? 0;
    }
  }

  private async incrementCount(
    key: string,
    ttlSeconds: number,
    resetAtMs: number,
    nowMs: number
  ): Promise<number> {
    const local = this.memoryCounters.get(key);
    const nextLocal =
      local && local.resetAtMs > nowMs ? local.count + 1 : 1;
    this.memoryCounters.set(key, { count: nextLocal, resetAtMs });

    if (this.backend.kind === "memory") {
      return nextLocal;
    }

    try {
      if (this.backend.kind === "upstash") {
        const next = await this.backend.client.incr(key);
        if (next === 1) {
          await this.backend.client.expire(key, ttlSeconds);
        }
        return next;
      }
      if (this.backend.kind === "local_redis") {
        const next = await this.backend.client.incr(key);
        if (next === 1) {
          await this.backend.client.expire(key, ttlSeconds);
        }
        return next;
      }
    } catch {
      return nextLocal;
    }

    return nextLocal;
  }

  async consumeOrThrow(params: {
    userId: string;
    bucket: QuotaBucket;
    limit: number;
  }): Promise<QuotaConsumptionResult> {
    const nowMs = Date.now();
    const { dayKey, resetAtMs, ttlSeconds } = computeUtcDayWindow(nowMs);
    const key = buildQuotaKey(params.userId, params.bucket, dayKey);

    if (params.limit <= 0) {
      throw new QuotaExceededError({
        bucket: params.bucket,
        limit: 0,
        used: 0,
        resetAtMs,
        message: `AI ${params.bucket} is currently disabled by platform quota settings.`,
      });
    }

    const current = await this.readCount(key, nowMs);
    if (current >= params.limit) {
      throw new QuotaExceededError({
        bucket: params.bucket,
        limit: params.limit,
        used: current,
        resetAtMs,
      });
    }

    const used = await this.incrementCount(key, ttlSeconds, resetAtMs, nowMs);
    if (used > params.limit) {
      throw new QuotaExceededError({
        bucket: params.bucket,
        limit: params.limit,
        used,
        resetAtMs,
      });
    }

    return {
      allowed: true,
      bucket: params.bucket,
      used,
      limit: params.limit,
      remaining: Math.max(0, params.limit - used),
      resetAtMs,
    };
  }

  async getUsage(params: {
    userId: string;
    bucket: QuotaBucket;
    limit: number;
  }): Promise<QuotaConsumptionResult> {
    const nowMs = Date.now();
    const { dayKey, resetAtMs } = computeUtcDayWindow(nowMs);
    const key = buildQuotaKey(params.userId, params.bucket, dayKey);
    const used = await this.readCount(key, nowMs);
    return {
      allowed: used < params.limit,
      bucket: params.bucket,
      used,
      limit: params.limit,
      remaining: Math.max(0, params.limit - used),
      resetAtMs,
    };
  }
}
