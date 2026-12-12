import type {
  AdminCronHeartbeatDto,
  CronJobId,
  InngestLastSyncAttemptDto,
  InngestSyncHealthDto,
} from "@repo/contracts";
import { getRedisBackend, type RedisBackend } from "./redis/client";

const HEARTBEAT_KEY_PREFIX = "cron:heartbeat:";
const LAST_SYNC_KEY = "cron:inngest_sync";
const HEARTBEAT_TTL_SECONDS = 7 * 24 * 60 * 60;
const LAST_SYNC_TTL_SECONDS = 30 * 24 * 60 * 60;
const FIFTEEN_MIN_MS = 15 * 60 * 1000;
const SCHEDULE_DRIFT_TOLERANCE_MS = 90 * 1000;
const HOURLY_STALE_GAP_MS = 95 * 60 * 1000;
const RECENT_SYNC_GRACE_MS = 70 * 60 * 1000;
const DAILY_SYNC_GRACE_MS = 25 * 60 * 60 * 1000;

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
  recordSyncAttempt?(
    input: Omit<InngestLastSyncAttemptDto, "syncedAt"> & { syncedAt?: number }
  ): Promise<InngestLastSyncAttemptDto>;
  getLastSyncAttempt?(): Promise<InngestLastSyncAttemptDto | null>;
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

function parseStoredSyncAttempt(raw: unknown): InngestLastSyncAttemptDto | null {
  if (!raw) return null;
  try {
    const obj =
      typeof raw === "string"
        ? (JSON.parse(raw) as Partial<InngestLastSyncAttemptDto>)
        : (raw as Partial<InngestLastSyncAttemptDto>);
    if (
      typeof obj.syncedAt === "number" &&
      Number.isFinite(obj.syncedAt) &&
      typeof obj.ok === "boolean" &&
      typeof obj.status === "number" &&
      typeof obj.modified === "boolean" &&
      typeof obj.functionCount === "number"
    ) {
      return {
        syncedAt: obj.syncedAt,
        ok: obj.ok,
        status: obj.status,
        modified: obj.modified,
        functionCount: obj.functionCount,
        serveUrl: typeof obj.serveUrl === "string" ? obj.serveUrl.slice(0, 240) : null,
        message: typeof obj.message === "string" ? obj.message.slice(0, 240) : null,
      };
    }
  } catch {
    // Ignore malformed sync payload
  }
  return null;
}

function isAutomatedHeartbeat(hb: AdminCronHeartbeatDto): boolean {
  if (hb.lastRunAt === null || hb.status === "never") return false;
  if (hb.summary?.startsWith("manual:")) return false;
  return true;
}

function isOff15MinuteBoundary(timestampMs: number): boolean {
  const remainder = ((timestampMs % FIFTEEN_MIN_MS) + FIFTEEN_MIN_MS) % FIFTEEN_MIN_MS;
  const distanceToBoundary = Math.min(remainder, FIFTEEN_MIN_MS - remainder);
  return distanceToBoundary > SCHEDULE_DRIFT_TOLERANCE_MS;
}

function formatUtcMinute(timestampMs: number): string {
  const minute = new Date(timestampMs).getUTCMinutes();
  return `:${String(minute).padStart(2, "0")}`;
}

/**
 * Pure diagnostic analyzer detecting Inngest Cloud manifest drift from live
 * cron heartbeats (e.g., `reconcile-undispatched-reminders` still firing on
 * an outdated 5-minute cadence like `:20`, or `system-daily-nudge-dispatcher`
 * never executing while sibling crons fire normally).
 */
export function analyzeInngestSyncHealth(
  heartbeats: readonly AdminCronHeartbeatDto[],
  lastSync: InngestLastSyncAttemptDto | null,
  nowMs: number = Date.now()
): InngestSyncHealthDto {
  const byId = new Map<CronJobId, AdminCronHeartbeatDto>();
  for (const hb of heartbeats) {
    byId.set(hb.jobId, hb);
  }

  const automated = heartbeats.filter(isAutomatedHeartbeat);
  const recentSuccessfulSync =
    lastSync !== null &&
    lastSync.ok &&
    nowMs >= lastSync.syncedAt &&
    nowMs - lastSync.syncedAt < RECENT_SYNC_GRACE_MS;

  const errorReasons: string[] = [];
  const staleReasons: string[] = [];
  let pendingVerification = false;

  if (lastSync && !lastSync.ok) {
    staleReasons.push(
      `Last Inngest sync attempt failed (HTTP ${lastSync.status})${lastSync.message ? `: ${lastSync.message}` : ""}.`
    );
  }

  // 1. Detect active cron runtime errors (unless superseded by a newer successful sync)
  for (const hb of automated) {
    if (
      hb.status === "error" &&
      (!lastSync?.ok || (hb.lastRunAt ?? 0) >= lastSync.syncedAt)
    ) {
      errorReasons.push(
        `${hb.jobId} reported an execution error${hb.summary ? `: ${hb.summary}` : ""}.`
      );
    }
  }

  // 2. Detect stale `*/5` schedule drift on `*/15` crons (e.g., firing at :20)
  for (const hb of automated) {
    if (hb.schedule !== "*/15 * * * *" || hb.lastRunAt === null) continue;
    const ranAfterLastSync =
      !lastSync?.ok || hb.lastRunAt > lastSync.syncedAt + 60_000;
    if (ranAfterLastSync && isOff15MinuteBoundary(hb.lastRunAt)) {
      staleReasons.push(
        `${hb.jobId} ran at ${formatUtcMinute(hb.lastRunAt)} (outdated */5 schedule instead of */15) — Inngest Cloud is serving an older manifest.`
      );
    }
  }

  // 3. Detect missing or stalled `system-daily-nudge-dispatcher` when sibling frequent crons run
  const frequentSiblings = (
    [
      "habit-nudge-dispatcher",
      "reconcile-undispatched-reminders",
      "habit-review-digest-cron",
    ] as const
  )
    .map((id) => byId.get(id))
    .filter((hb): hb is AdminCronHeartbeatDto =>
      Boolean(hb && isAutomatedHeartbeat(hb))
    );

  const dailyNudgeHb = byId.get("system-daily-nudge-dispatcher");
  const dailyNudgeAutomated = dailyNudgeHb
    ? isAutomatedHeartbeat(dailyNudgeHb)
    : false;

  if (frequentSiblings.length > 0) {
    const newestSiblingMs = Math.max(
      ...frequentSiblings.map((hb) => hb.lastRunAt ?? 0)
    );
    if (!dailyNudgeAutomated) {
      if (recentSuccessfulSync) {
        pendingVerification = true;
      } else {
        staleReasons.push(
          "system-daily-nudge-dispatcher has never executed while sibling crons are active — re-sync /api/inngest with Inngest Cloud."
        );
      }
    } else if (
      dailyNudgeHb?.lastRunAt !== null &&
      dailyNudgeHb?.lastRunAt !== undefined &&
      newestSiblingMs - dailyNudgeHb.lastRunAt > HOURLY_STALE_GAP_MS
    ) {
      if (recentSuccessfulSync) {
        pendingVerification = true;
      } else {
        staleReasons.push(
          "system-daily-nudge-dispatcher has not run in over 95 minutes while sibling crons remain active."
        );
      }
    }
  }

  // 4. Detect missing `operation-staleness-audit-cron` when the daily sweeper IS running
  const farFutureHb = byId.get("far-future-reminder-sweeper");
  const stalenessHb = byId.get("operation-staleness-audit-cron");
  const dailyGraceActive =
    lastSync !== null &&
    lastSync.ok &&
    nowMs >= lastSync.syncedAt &&
    nowMs - lastSync.syncedAt < DAILY_SYNC_GRACE_MS;

  if (
    farFutureHb &&
    isAutomatedHeartbeat(farFutureHb) &&
    (!stalenessHb || !isAutomatedHeartbeat(stalenessHb)) &&
    !dailyGraceActive
  ) {
    staleReasons.push(
      "operation-staleness-audit-cron has never executed while daily sweeper crons are active."
    );
  }

  if (errorReasons.length > 0) {
    return {
      state: "error",
      reasons: [...errorReasons, ...staleReasons],
      lastSync,
    };
  }

  if (staleReasons.length > 0) {
    return {
      state: "stale",
      reasons: staleReasons,
      lastSync,
    };
  }

  if (automated.length === 0) {
    if (recentSuccessfulSync) {
      return {
        state: "pending_verification",
        reasons: [
          `Synced ${lastSync.functionCount} functions with Inngest Cloud — awaiting the first scheduled cron tick.`,
        ],
        lastSync,
      };
    }
    return {
      state: "never_synced",
      reasons: [
        "No automated Inngest cron heartbeats have been recorded yet in this environment.",
      ],
      lastSync,
    };
  }

  if (pendingVerification && lastSync) {
    return {
      state: "pending_verification",
      reasons: [
        `Synced ${lastSync.functionCount} functions with Inngest Cloud — awaiting the next top-of-hour system-daily-nudge-dispatcher tick.`,
      ],
      lastSync,
    };
  }

  return {
    state: "synced",
    reasons: [],
    lastSync,
  };
}

export class RedisCronHeartbeatTracker implements CronHeartbeatTrackerPort {
  private readonly memoryFallback = new Map<CronJobId, StoredHeartbeat>();
  private lastSyncMemoryFallback: InngestLastSyncAttemptDto | null = null;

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

  async recordSyncAttempt(
    input: Omit<InngestLastSyncAttemptDto, "syncedAt"> & { syncedAt?: number }
  ): Promise<InngestLastSyncAttemptDto> {
    const record: InngestLastSyncAttemptDto = {
      syncedAt: input.syncedAt ?? Date.now(),
      ok: input.ok,
      status: input.status,
      modified: input.modified,
      functionCount: input.functionCount,
      serveUrl: input.serveUrl ? input.serveUrl.slice(0, 240) : null,
      message: input.message ? input.message.slice(0, 240) : null,
    };
    this.lastSyncMemoryFallback = record;

    const backend = this.backendResolver();
    const serialized = JSON.stringify(record);
    try {
      if (backend.kind === "upstash") {
        await backend.client.set(LAST_SYNC_KEY, serialized, {
          ex: LAST_SYNC_TTL_SECONDS,
        });
      } else if (backend.kind === "local_redis") {
        await backend.client.set(
          LAST_SYNC_KEY,
          serialized,
          "EX",
          LAST_SYNC_TTL_SECONDS
        );
      }
    } catch {
      // Never fail sync action due to telemetry storage
    }

    return record;
  }

  async getLastSyncAttempt(): Promise<InngestLastSyncAttemptDto | null> {
    const backend = this.backendResolver();
    try {
      let raw: unknown = null;
      if (backend.kind === "upstash") {
        raw = await backend.client.get(LAST_SYNC_KEY);
      } else if (backend.kind === "local_redis") {
        raw = await backend.client.get(LAST_SYNC_KEY);
      }
      const parsed = parseStoredSyncAttempt(raw);
      if (parsed) return parsed;
    } catch {
      // Fall back to in-memory record
    }
    return this.lastSyncMemoryFallback;
  }
}

export const defaultCronHeartbeatTracker: CronHeartbeatTrackerPort =
  new RedisCronHeartbeatTracker();
