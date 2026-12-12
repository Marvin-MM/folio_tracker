import { Inngest } from "inngest";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_INNGEST_CONCURRENCY,
  INNGEST_CRON_CONCURRENCY,
  resolveInngestConcurrency,
  resolveInngestServeOrigin,
  resolveInngestServeUrl,
} from "@repo/core/inngest-client";
import { RedisCronHeartbeatTracker } from "@repo/core/providers/cron-heartbeat";
import { inngestFunctions } from "@/server/inngest/registry";
import { syncInngestAppNow } from "@/server/inngest/sync";

interface InspectableInngestFn {
  opts?: {
    id?: string;
    concurrency?: number | { limit: number } | Array<{ limit: number }>;
    triggers?: Array<{ cron?: string; event?: string }>;
  };
}

function extractConcurrencyLimits(
  concurrency:
    | number
    | { limit: number }
    | Array<{ limit: number }>
    | undefined
): number[] {
  if (typeof concurrency === "number") return [concurrency];
  if (Array.isArray(concurrency)) {
    return concurrency.map((entry) => entry.limit);
  }
  if (concurrency && typeof concurrency.limit === "number") {
    return [concurrency.limit];
  }
  return [];
}

describe("Inngest Free-Plan Concurrency & Function Registry", () => {
  it("defaults concurrency to 5 and safely parses positive integer overrides", () => {
    expect(DEFAULT_INNGEST_CONCURRENCY).toBe(5);
    expect(INNGEST_CRON_CONCURRENCY).toBe(1);

    expect(resolveInngestConcurrency(undefined)).toBe(5);
    expect(resolveInngestConcurrency("")).toBe(5);
    expect(resolveInngestConcurrency("   ")).toBe(5);
    expect(resolveInngestConcurrency("0")).toBe(5);
    expect(resolveInngestConcurrency("-4")).toBe(5);
    expect(resolveInngestConcurrency("abc")).toBe(5);
    expect(resolveInngestConcurrency("2.5")).toBe(5);

    expect(resolveInngestConcurrency("3")).toBe(3);
    expect(resolveInngestConcurrency("5")).toBe(5);
    expect(resolveInngestConcurrency("25")).toBe(25);
  });

  it("registers all 18 unique functions within the Free-Plan concurrency limit (<= 5)", () => {
    expect(inngestFunctions).toHaveLength(18);

    const seenIds = new Set<string>();

    for (const rawFn of inngestFunctions) {
      const fn = rawFn as unknown as InspectableInngestFn;
      const id = fn.opts?.id;
      expect(id, "Every Inngest function must declare a stable id").toBeTruthy();
      expect(seenIds.has(id!)).toBe(false);
      seenIds.add(id!);

      const limits = extractConcurrencyLimits(fn.opts?.concurrency);
      expect(
        limits.length,
        `Function '${id}' must explicitly set concurrency`
      ).toBeGreaterThan(0);

      for (const limit of limits) {
        expect(
          limit,
          `Function '${id}' concurrency (${limit}) must be between 1 and Free-Plan cap (${DEFAULT_INNGEST_CONCURRENCY})`
        ).toBeGreaterThanOrEqual(1);
        expect(
          limit,
          `Function '${id}' concurrency (${limit}) exceeds Inngest Free-Plan limit (${DEFAULT_INNGEST_CONCURRENCY})`
        ).toBeLessThanOrEqual(DEFAULT_INNGEST_CONCURRENCY);
      }

      const isCron = (fn.opts?.triggers ?? []).some(
        (trigger) => typeof trigger.cron === "string"
      );
      if (isCron) {
        expect(
          limits,
          `Cron function '${id}' should enforce singleton concurrency (1)`
        ).toEqual([1]);
      }
    }
  });

  it("resolves canonical serveOrigin for production while keeping preview and dev dynamic", () => {
    expect(
      resolveInngestServeOrigin({
        NODE_ENV: "development",
        NEXT_PUBLIC_SITE_URL: "https://folio.renult.xyz",
      })
    ).toBeNull();

    expect(
      resolveInngestServeOrigin({
        NODE_ENV: "production",
        VERCEL_ENV: "preview",
        NEXT_PUBLIC_SITE_URL: "https://folio.renult.xyz",
      })
    ).toBeNull();

    expect(
      resolveInngestServeOrigin({
        NODE_ENV: "production",
        VERCEL_ENV: "production",
        BETTER_AUTH_URL: "http://localhost:3000",
        VERCEL_PROJECT_PRODUCTION_URL: "folio.renult.xyz",
      })
    ).toBe("https://folio.renult.xyz");

    expect(
      resolveInngestServeUrl({
        NODE_ENV: "production",
        VERCEL_ENV: "production",
        INNGEST_SERVE_ORIGIN: "https://custom.folio.renult.xyz/",
      })
    ).toBe("https://custom.folio.renult.xyz/api/inngest");
  });

  it("syncInngestAppNow registers all 18 functions including system-daily-nudge-dispatcher and updated */15 schedule", async () => {
    interface CapturedRegisterPayload {
      url?: string;
      appName?: string;
      functions?: Array<{ id: string; triggers?: Array<{ cron?: string }> }>;
    }
    const captured: { url: string; body: CapturedRegisterPayload | null } = {
      url: "",
      body: null,
    };

    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      captured.url = typeof input === "string" ? input : input.toString();
      if (typeof init?.body === "string") {
        captured.body = JSON.parse(init.body) as CapturedRegisterPayload;
      }
      return new Response(
        JSON.stringify({ status: 200, modified: true, skipped: false }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const testClient = new Inngest({
      id: "folio",
      isDev: false,
      eventKey: "test-event-key",
      signingKey: "signkey-prod-0123456789abcdef0123456789abcdef",
      fetch: mockFetch,
    });

    const tracker = new RedisCronHeartbeatTracker(() => ({ kind: "memory" }));
    const fixedNow = Date.parse("2026-12-12T19:30:00.000Z");

    const result = await syncInngestAppNow({
      client: testClient,
      functions: inngestFunctions,
      tracker,
      now: () => fixedNow,
      env: {
        NODE_ENV: "production",
        VERCEL_ENV: "production",
        NEXT_PUBLIC_SITE_URL: "https://folio.renult.xyz",
        INNGEST_SIGNING_KEY: "signkey-prod-0123456789abcdef0123456789abcdef",
      },
    });

    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(result.modified).toBe(true);
    expect(result.functionCount).toBe(18);
    expect(result.serveUrl).toBe("https://folio.renult.xyz/api/inngest");

    expect(captured.url).toContain("/fn/register");
    expect(captured.body?.url).toBe("https://folio.renult.xyz/api/inngest");
    expect(captured.body?.appName).toBe("folio");
    expect(captured.body?.functions).toHaveLength(18);

    const dailyNudge = captured.body?.functions?.find(
      (fn) => fn.id === "folio-system-daily-nudge-dispatcher"
    );
    expect(dailyNudge?.triggers).toEqual([{ cron: "0 * * * *" }]);

    const reconcile = captured.body?.functions?.find(
      (fn) => fn.id === "folio-reconcile-undispatched-reminders"
    );
    expect(reconcile?.triggers).toEqual([{ cron: "*/15 * * * *" }]);

    const persisted = await tracker.getLastSyncAttempt();
    expect(persisted).toMatchObject({
      syncedAt: fixedNow,
      ok: true,
      status: 200,
      modified: true,
      functionCount: 18,
      serveUrl: "https://folio.renult.xyz/api/inngest",
    });
  });

  it("returns actionable error when INNGEST_SIGNING_KEY is missing in production", async () => {
    const testClient = new Inngest({ id: "folio", isDev: false });
    const tracker = new RedisCronHeartbeatTracker(() => ({ kind: "memory" }));

    const result = await syncInngestAppNow({
      client: testClient,
      functions: inngestFunctions,
      tracker,
      env: {
        NODE_ENV: "production",
        VERCEL_ENV: "production",
        NEXT_PUBLIC_SITE_URL: "https://folio.renult.xyz",
      },
    });

    expect(result.ok).toBe(false);
    expect(result.status).toBe(400);
    expect(result.message).toContain("INNGEST_SIGNING_KEY");
  });
});
