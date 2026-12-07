import { cache } from "react";
import { after } from "next/server";
import { nudgeRepository } from "@repo/core/dal/nudge-repository";
import { defaultActivityTracker } from "@repo/core/providers/activity-tracker";

const RETURN_THROTTLE_MS = 5 * 60 * 1000;
const MAX_THROTTLE_KEYS = 5_000;
const recentReturnChecks = new Map<string, number>();

async function runActivityHeartbeat(userId: string): Promise<void> {
  const nowMs = Date.now();
  await defaultActivityTracker.touchActive(userId, nowMs);

  const lastChecked = recentReturnChecks.get(userId);
  if (lastChecked !== undefined && nowMs - lastChecked < RETURN_THROTTLE_MS) {
    return;
  }

  if (recentReturnChecks.size >= MAX_THROTTLE_KEYS) {
    const oldest = recentReturnChecks.keys().next().value;
    if (oldest) recentReturnChecks.delete(oldest);
  }
  recentReturnChecks.set(userId, nowMs);

  await nudgeRepository.recordUserReturn(userId, nowMs);
}

const scheduleOncePerRequest = cache((userId: string): void => {
  if (!userId || process.env.VITEST === "true" || process.env.NODE_ENV === "test") {
    return;
  }

  try {
    after(async () => {
      try {
        await runActivityHeartbeat(userId);
      } catch {
        // Non-blocking best-effort activity heartbeat
      }
    });
  } catch {
    void runActivityHeartbeat(userId).catch(() => undefined);
  }
});

export function scheduleActivityHeartbeat(userId: string): void {
  scheduleOncePerRequest(userId);
}
