import { getRedisBackend, type RedisBackend } from "./redis/client";

const ACTIVITY_KEY_PREFIX = "user:last_active:";
const ACTIVITY_TTL_SECONDS = 86_400;
const WRITE_THROTTLE_MS = 5 * 60 * 1000;
const MAX_LOCAL_CACHE_ENTRIES = 5_000;

export interface ActivityTrackerPort {
  touchActive(userId: string, nowMs?: number): Promise<void>;
  getLastActiveAt(userId: string): Promise<number | null>;
  getLastActiveBatch(userIds: readonly string[]): Promise<Map<string, number | null>>;
}

function parseTimestamp(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

export class InMemoryActivityTracker implements ActivityTrackerPort {
  private readonly store = new Map<string, { value: number; expiresAt: number }>();

  constructor(private readonly now: () => number = () => Date.now()) {}

  async touchActive(userId: string, nowMs = this.now()): Promise<void> {
    if (!userId) return;
    this.store.set(userId, {
      value: nowMs,
      expiresAt: nowMs + ACTIVITY_TTL_SECONDS * 1000,
    });
  }

  async getLastActiveAt(userId: string): Promise<number | null> {
    const entry = this.store.get(userId);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.store.delete(userId);
      return null;
    }
    return entry.value;
  }

  async getLastActiveBatch(
    userIds: readonly string[]
  ): Promise<Map<string, number | null>> {
    const out = new Map<string, number | null>();
    for (const userId of userIds) {
      out.set(userId, await this.getLastActiveAt(userId));
    }
    return out;
  }

  clear(): void {
    this.store.clear();
  }
}

export class RedisActivityTracker implements ActivityTrackerPort {
  private readonly throttleCache = new Map<string, number>();
  private readonly memoryFallback = new InMemoryActivityTracker();

  constructor(
    private readonly backendResolver: () => RedisBackend = getRedisBackend,
    private readonly throttleMs: number = WRITE_THROTTLE_MS
  ) {}

  private rememberWrite(userId: string, nowMs: number): void {
    if (this.throttleCache.size >= MAX_LOCAL_CACHE_ENTRIES) {
      const oldestKey = this.throttleCache.keys().next().value;
      if (oldestKey) this.throttleCache.delete(oldestKey);
    }
    this.throttleCache.set(userId, nowMs);
  }

  async touchActive(userId: string, nowMs = Date.now()): Promise<void> {
    if (!userId) return;
    const prev = this.throttleCache.get(userId);
    if (prev !== undefined && nowMs - prev < this.throttleMs) {
      return;
    }

    this.rememberWrite(userId, nowMs);
    await this.memoryFallback.touchActive(userId, nowMs);

    const backend = this.backendResolver();
    const key = `${ACTIVITY_KEY_PREFIX}${userId}`;

    try {
      if (backend.kind === "upstash") {
        await backend.client.set(key, String(nowMs), {
          ex: ACTIVITY_TTL_SECONDS,
        });
      } else if (backend.kind === "local_redis") {
        await backend.client.set(key, String(nowMs), "EX", ACTIVITY_TTL_SECONDS);
      }
    } catch {
      // Never block or fail user requests when Redis is transiently unreachable
    }
  }

  async getLastActiveAt(userId: string): Promise<number | null> {
    const result = await this.getLastActiveBatch([userId]);
    return result.get(userId) ?? null;
  }

  async getLastActiveBatch(
    userIds: readonly string[]
  ): Promise<Map<string, number | null>> {
    const out = new Map<string, number | null>();
    if (userIds.length === 0) return out;

    const uniqueIds = Array.from(new Set(userIds));
    const backend = this.backendResolver();

    if (backend.kind === "memory") {
      return this.memoryFallback.getLastActiveBatch(uniqueIds);
    }

    const keys = uniqueIds.map((id) => `${ACTIVITY_KEY_PREFIX}${id}`);

    try {
      if (backend.kind === "upstash") {
        const values = await backend.client.mget<Array<string | number | null>>(
          ...keys
        );
        for (let i = 0; i < uniqueIds.length; i++) {
          const userId = uniqueIds[i]!;
          const parsed = parseTimestamp(values[i]);
          out.set(
            userId,
            parsed ?? (await this.memoryFallback.getLastActiveAt(userId))
          );
        }
        return out;
      }

      if (backend.kind === "local_redis") {
        const values = await backend.client.mget(...keys);
        for (let i = 0; i < uniqueIds.length; i++) {
          const userId = uniqueIds[i]!;
          const parsed = parseTimestamp(values[i]);
          out.set(
            userId,
            parsed ?? (await this.memoryFallback.getLastActiveAt(userId))
          );
        }
        return out;
      }
    } catch {
      return this.memoryFallback.getLastActiveBatch(uniqueIds);
    }

    return this.memoryFallback.getLastActiveBatch(uniqueIds);
  }
}

export const defaultActivityTracker: ActivityTrackerPort =
  new RedisActivityTracker();
