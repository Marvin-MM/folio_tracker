import type { AdminCronHeartbeatDto, CronJobId } from "@repo/contracts";
import { getRedisBackend, type RedisBackend } from "./redis/client";

const HEARTBEAT_KEY_PREFIX = "cron:heartbeat:";
const HEARTBEAT_TTL_SECONDS = 7 * 24 * 60 * 60;

export const TRACKED_CRON_JOBS: ReadonlyArray<{
  jobId: CronJobId;
  schedule: string;
}> = [
  { jobId: "system-daily-nudge-dispatcher", schedule: "0 * * * *" },
  { jobId: "habit-nudge-dispatcher", schedule: "*/15 * * * *" },
  { jobId: "reconcile-undispatched-reminders", schedule: "*/15 * * * *" },
  { jobId: "habit-review-digest-cron", schedule: "0 * * * *" },
  { jobId: "far-future-reminder-sweeper", schedule: "0 0 * * *" },
  { jobId: "operation-staleness-audit-cron", schedule: "0 7 * * *" },
];

interface StoredHeartbeat {
  lastRunAt: number;
  status: "ok" | "error";
  summary: string | null;
}

export interface CronHeartbeatTrackerPort {
  record(
    jobId: CronJobId,
    input: { status: "ok" | "error"; summary?: string | null; nowMs?: number }
  ): Promise<void>;
  listAll(): Promise<AdminCronHeartbeatDto[]>;
}

function parseStoredHeartbeat(raw: unknown): StoredHeartbeat | null {
  if (!raw) return null;
  try {
    const obj =
      typeof raw === "string"
        ? (JSON.parse(raw) as Partial<StoredHeartbeat>)
        : (raw as Partial<StoredHeartbeat>);
    if (
      typeof obj.lastRunAt === "number" &&
      Number.isFinite(obj.lastRunAt) &&
      (obj.status === "ok" || obj.status === "error")
    ) {
      return {
        lastRunAt: obj.lastRunAt,
        status: obj.status,
        summary: typeof obj.summary === "string" ? obj.summary.slice(0, 180) : null,
      };
    }
  } catch {
    // Ignore malformed heartbeat payload
  }
  return null;
}

export class RedisCronHeartbeatTracker implements CronHeartbeatTrackerPort {
  private readonly memoryFallback = new Map<CronJobId, StoredHeartbeat>();

  constructor(
    private readonly backendResolver: () => RedisBackend = getRedisBackend
  ) {}

  async record(
    jobId: CronJobId,
    input: { status: "ok" | "error"; summary?: string | null; nowMs?: number }
  ): Promise<void> {
    const payload: StoredHeartbeat = {
      lastRunAt: input.nowMs ?? Date.now(),
      status: input.status,
      summary: input.summary ? input.summary.slice(0, 180) : null,
    };
    this.memoryFallback.set(jobId, payload);

    const backend = this.backendResolver();
    const key = `${HEARTBEAT_KEY_PREFIX}${jobId}`;
    const serialized = JSON.stringify(payload);

    try {
      if (backend.kind === "upstash") {
        await backend.client.set(key, serialized, { ex: HEARTBEAT_TTL_SECONDS });
      } else if (backend.kind === "local_redis") {
        await backend.client.set(key, serialized, "EX", HEARTBEAT_TTL_SECONDS);
      }
    } catch {
      // Never fail a cron run due to telemetry storage
    }
  }

  async listAll(): Promise<AdminCronHeartbeatDto[]> {
    const backend = this.backendResolver();
    const keys = TRACKED_CRON_JOBS.map(
      (job) => `${HEARTBEAT_KEY_PREFIX}${job.jobId}`
    );

    let remoteValues: Array<unknown> | null = null;
    try {
      if (backend.kind === "upstash") {
        remoteValues = await backend.client.mget<Array<unknown>>(...keys);
      } else if (backend.kind === "local_redis") {
        remoteValues = await backend.client.mget(...keys);
      }
    } catch {
      remoteValues = null;
    }

    return TRACKED_CRON_JOBS.map((job, idx) => {
      const parsed =
        parseStoredHeartbeat(remoteValues?.[idx]) ??
        this.memoryFallback.get(job.jobId) ??
        null;
      return {
        jobId: job.jobId,
        schedule: job.schedule,
        lastRunAt: parsed?.lastRunAt ?? null,
        status: parsed?.status ?? "never",
        summary: parsed?.summary ?? null,
      };
    });
  }
}

export const defaultCronHeartbeatTracker: CronHeartbeatTrackerPort =
  new RedisCronHeartbeatTracker();
