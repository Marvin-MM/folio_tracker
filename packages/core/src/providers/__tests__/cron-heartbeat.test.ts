import { describe, expect, it, vi } from "vitest";
import type { AdminCronHeartbeatDto } from "@repo/contracts";
import {
  analyzeInngestSyncHealth,
  RedisCronHeartbeatTracker,
  TRACKED_CRON_JOBS,
} from "../cron-heartbeat";

function buildHeartbeats(
  overrides: Partial<
    Record<
      AdminCronHeartbeatDto["jobId"],
      Partial<Pick<AdminCronHeartbeatDto, "lastRunAt" | "status" | "summary">>
    >
  > = {}
): AdminCronHeartbeatDto[] {
  return TRACKED_CRON_JOBS.map((job) => ({
    jobId: job.jobId,
    schedule: job.schedule,
    lastRunAt: overrides[job.jobId]?.lastRunAt ?? null,
    status: overrides[job.jobId]?.status ?? "never",
    summary: overrides[job.jobId]?.summary ?? null,
  }));
}

describe("analyzeInngestSyncHealth & RedisCronHeartbeatTracker", () => {
  const nowMs = Date.parse("2026-12-12T19:29:00.000Z"); // 22:29 EAT

  it("detects stale Inngest Cloud manifest from :20 (*/5) drift and missing system-daily-nudge-dispatcher", () => {
    // Exact production pattern observed when Inngest Cloud has not re-synced since adding new crons
    const heartbeats = buildHeartbeats({
      "habit-nudge-dispatcher": {
        lastRunAt: Date.parse("2026-12-12T19:15:00.000Z"),
        status: "ok",
        summary: "checked=0, emitted=0",
      },
      "reconcile-undispatched-reminders": {
        lastRunAt: Date.parse("2026-12-12T19:20:00.000Z"), // :20 proves stale */5 schedule
        status: "ok",
        summary: "reminders=0, notifications=0",
      },
      "habit-review-digest-cron": {
        lastRunAt: Date.parse("2026-12-12T19:00:00.000Z"),
        status: "ok",
        summary: "pairs=0, emitted=0",
      },
      "far-future-reminder-sweeper": {
        lastRunAt: Date.parse("2026-12-12T00:00:00.000Z"),
        status: "ok",
        summary: "promoted=0",
      },
    });

    const health = analyzeInngestSyncHealth(heartbeats, null, nowMs);
    expect(health.state).toBe("stale");
    expect(health.reasons.some((r) => r.includes(":20") && r.includes("*/5"))).toBe(
      true
    );
    expect(
      health.reasons.some((r) => r.includes("system-daily-nudge-dispatcher"))
    ).toBe(true);
    expect(
      health.reasons.some((r) => r.includes("operation-staleness-audit-cron"))
    ).toBe(true);
  });

  it("reports pending_verification right after a successful sync before the next top-of-hour tick", () => {
    const syncedAt = Date.parse("2026-12-12T19:25:00.000Z");
    const heartbeats = buildHeartbeats({
      "habit-nudge-dispatcher": {
        lastRunAt: Date.parse("2026-12-12T19:15:00.000Z"),
        status: "ok",
      },
      "reconcile-undispatched-reminders": {
        // Older :20 run happened BEFORE syncedAt, so it no longer triggers stale drift
        lastRunAt: Date.parse("2026-12-12T19:20:00.000Z"),
        status: "ok",
      },
      "far-future-reminder-sweeper": {
        lastRunAt: Date.parse("2026-12-12T00:00:00.000Z"),
        status: "ok",
      },
    });

    const health = analyzeInngestSyncHealth(
      heartbeats,
      {
        syncedAt,
        ok: true,
        status: 200,
        modified: true,
        functionCount: 18,
        serveUrl: "https://folio.renult.xyz/api/inngest",
        message: "Updated",
      },
      nowMs
    );

    expect(health.state).toBe("pending_verification");
    expect(health.reasons[0]).toContain("18 functions");
  });

  it("reports synced when all active crons run on schedule and daily nudges are fresh", () => {
    const heartbeats = buildHeartbeats({
      "system-daily-nudge-dispatcher": {
        lastRunAt: Date.parse("2026-12-12T19:00:00.000Z"),
        status: "ok",
        summary: "checked=4, delivered=1, skipped=3",
      },
      "habit-nudge-dispatcher": {
        lastRunAt: Date.parse("2026-12-12T19:15:00.000Z"),
        status: "ok",
      },
      "reconcile-undispatched-reminders": {
        lastRunAt: Date.parse("2026-12-12T19:15:04.000Z"), // within 90s jitter of :15
        status: "ok",
      },
      "habit-review-digest-cron": {
        lastRunAt: Date.parse("2026-12-12T19:00:00.000Z"),
        status: "ok",
      },
      "far-future-reminder-sweeper": {
        lastRunAt: Date.parse("2026-12-12T00:00:00.000Z"),
        status: "ok",
      },
      "operation-staleness-audit-cron": {
        lastRunAt: Date.parse("2026-12-12T07:00:00.000Z"),
        status: "ok",
      },
    });

    const health = analyzeInngestSyncHealth(heartbeats, null, nowMs);
    expect(health.state).toBe("synced");
    expect(health.reasons).toEqual([]);
  });

  it("surfaces error state when any automated cron recorded an execution error", () => {
    const heartbeats = buildHeartbeats({
      "system-daily-nudge-dispatcher": {
        lastRunAt: Date.parse("2026-12-12T19:00:00.000Z"),
        status: "error",
        summary: "Turso connection timed out",
      },
      "habit-nudge-dispatcher": {
        lastRunAt: Date.parse("2026-12-12T19:15:00.000Z"),
        status: "ok",
      },
    });

    const health = analyzeInngestSyncHealth(heartbeats, null, nowMs);
    expect(health.state).toBe("error");
    expect(health.reasons[0]).toContain("Turso connection timed out");
  });

  it("ignores legacy manual: summaries so manual admin clicks never mask unsynced crons", () => {
    const heartbeats = buildHeartbeats({
      "system-daily-nudge-dispatcher": {
        lastRunAt: Date.parse("2026-12-12T19:22:00.000Z"),
        status: "ok",
        summary: "manual: checked=4, delivered=0, skipped=4",
      },
      "habit-nudge-dispatcher": {
        lastRunAt: Date.parse("2026-12-12T19:15:00.000Z"),
        status: "ok",
      },
    });

    const health = analyzeInngestSyncHealth(heartbeats, null, nowMs);
    expect(health.state).toBe("stale");
    expect(
      health.reasons.some((r) => r.includes("system-daily-nudge-dispatcher"))
    ).toBe(true);
  });

  it("reports never_synced when no automated cron heartbeats have been recorded", () => {
    const health = analyzeInngestSyncHealth(buildHeartbeats(), null, nowMs);
    expect(health.state).toBe("never_synced");
  });

  it("persists and reads sync attempts across Redis and memory fallback", async () => {
    const store = new Map<string, string>();
    const setMock = vi.fn(async (key: string, value: string) => {
      store.set(key, value);
      return "OK";
    });
    const getMock = vi.fn(async (key: string) => store.get(key) ?? null);
    const mgetMock = vi.fn(async (...keys: string[]) =>
      keys.map((k) => store.get(k) ?? null)
    );

    const tracker = new RedisCronHeartbeatTracker(() => ({
      kind: "upstash",
      client: {
        set: setMock,
        get: getMock,
        mget: mgetMock,
      } as never,
    }));

    const saved = await tracker.recordSyncAttempt({
      syncedAt: nowMs,
      ok: true,
      status: 200,
      modified: true,
      functionCount: 18,
      serveUrl: "https://folio.renult.xyz/api/inngest",
      message: "Manifest updated",
    });

    expect(saved.ok).toBe(true);
    expect(setMock).toHaveBeenCalledWith(
      "cron:inngest_sync",
      expect.any(String),
      expect.objectContaining({ ex: 30 * 24 * 60 * 60 })
    );

    const loaded = await tracker.getLastSyncAttempt();
    expect(loaded).toEqual(saved);
  });
});
