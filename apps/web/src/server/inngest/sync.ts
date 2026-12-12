import { serve } from "inngest/next";
import { NextRequest } from "next/server";
import type { AdminInngestSyncResultDto } from "@repo/contracts";
import {
  inngest,
  normalizeInngestServeOrigin,
  resolveInngestServeOrigin,
} from "@repo/core/inngest-client";
import {
  defaultCronHeartbeatTracker,
  type CronHeartbeatTrackerPort,
} from "@repo/core/providers/cron-heartbeat";
import { inngestFunctions } from "@/server/inngest/registry";

export interface SyncInngestAppOptions {
  /** Fallback origin derived from the current admin HTTP request headers. */
  requestOrigin?: string | null;
  env?: Record<string, string | undefined>;
  client?: typeof inngest;
  functions?: typeof inngestFunctions;
  tracker?: CronHeartbeatTrackerPort;
  now?: () => number;
}

function sanitizeSyncMessage(raw: unknown, status: number, modified: boolean): string {
  if (typeof raw === "string" && raw.trim().length > 0) {
    return raw.trim().slice(0, 240);
  }
  if (status >= 200 && status < 300) {
    return modified
      ? "Inngest Cloud manifest updated with the latest function definitions."
      : "Inngest Cloud confirmed all functions are already up to date.";
  }
  return `Inngest registration returned HTTP ${status}.`;
}

/**
 * Triggers Inngest v4's official Out-of-Band app registration (`PUT /api/inngest`
 * -> signed `POST https://api.inngest.com/fn/register`) directly from the live
 * server runtime, registering all 18 functions and updated cron schedules.
 *
 * Strictly gated behind `requireAdmin()` at the Server Action boundary.
 */
export async function syncInngestAppNow(
  options: SyncInngestAppOptions = {}
): Promise<AdminInngestSyncResultDto> {
  const env = options.env ?? process.env;
  const client = options.client ?? inngest;
  const functions = options.functions ?? inngestFunctions;
  const tracker = options.tracker ?? defaultCronHeartbeatTracker;
  const syncedAt = (options.now ?? Date.now)();
  const isProdVercel = env.VERCEL_ENV?.trim() === "production";

  const targetOrigin =
    resolveInngestServeOrigin(env) ??
    normalizeInngestServeOrigin(options.requestOrigin, {
      rejectLoopback: isProdVercel,
    });

  if (!targetOrigin) {
    const result: AdminInngestSyncResultDto = {
      syncedAt,
      ok: false,
      status: 400,
      modified: false,
      functionCount: functions.length,
      serveUrl: null,
      message:
        "Could not determine a public HTTPS origin for /api/inngest. Set NEXT_PUBLIC_SITE_URL, BETTER_AUTH_URL, or INNGEST_SERVE_ORIGIN.",
    };
    await tracker.recordSyncAttempt?.(result);
    return result;
  }

  const serveUrl = `${targetOrigin}/api/inngest`;
  const isCloudMode = client.mode === "cloud" || isProdVercel;
  if (isCloudMode && !env.INNGEST_SIGNING_KEY?.trim() && !client.signingKey) {
    const result: AdminInngestSyncResultDto = {
      syncedAt,
      ok: false,
      status: 400,
      modified: false,
      functionCount: functions.length,
      serveUrl,
      message:
        "INNGEST_SIGNING_KEY is not configured. Add it in Vercel Project Settings before syncing with Inngest Cloud.",
    };
    await tracker.recordSyncAttempt?.(result);
    return result;
  }

  try {
    const handler = serve({
      client,
      functions,
      serveOrigin: targetOrigin,
      servePath: "/api/inngest",
      enableUnauthedSync: true,
    });

    const parsedServeUrl = new URL(serveUrl);
    const req = new NextRequest(serveUrl, {
      method: "PUT",
      headers: {
        host: parsedServeUrl.host,
      },
    });

    const response = await handler.PUT(req, undefined);
    const status = response.status;
    let bodyJson: { message?: unknown; error?: unknown; modified?: unknown } =
      {};
    try {
      const text = await response.text();
      if (text.trim().length > 0) {
        bodyJson = JSON.parse(text) as {
          message?: unknown;
          error?: unknown;
          modified?: unknown;
        };
      }
    } catch {
      bodyJson = {};
    }

    const ok = status >= 200 && status < 300;
    const modified = Boolean(bodyJson.modified);
    const message = sanitizeSyncMessage(
      bodyJson.message ?? bodyJson.error,
      status,
      modified
    );

    const result: AdminInngestSyncResultDto = {
      syncedAt,
      ok,
      status,
      modified,
      functionCount: functions.length,
      serveUrl,
      message,
    };
    await tracker.recordSyncAttempt?.(result);
    return result;
  } catch (error) {
    const message =
      error instanceof Error && error.message.trim().length > 0
        ? error.message.trim().slice(0, 240)
        : "Unexpected error while syncing Inngest functions.";
    const result: AdminInngestSyncResultDto = {
      syncedAt,
      ok: false,
      status: 500,
      modified: false,
      functionCount: functions.length,
      serveUrl,
      message,
    };
    await tracker.recordSyncAttempt?.(result);
    return result;
  }
}
