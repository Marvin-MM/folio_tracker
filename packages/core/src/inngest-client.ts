import { Inngest } from "inngest";

/**
 * Default per-function concurrency ceiling compatible with the Inngest Free
 * Plan (which enforces a hard plan limit of 5 concurrent steps).
 *
 * Override via `INNGEST_CONCURRENCY_LIMIT` (e.g. `25`) when running on a paid
 * Inngest plan, then re-sync `/api/inngest`.
 */
export const DEFAULT_INNGEST_CONCURRENCY = 5;

/**
 * Singleton concurrency limit for periodic cron sweepers so overlapping ticks
 * never double-scan or waste monthly Free-Plan executions.
 */
export const INNGEST_CRON_CONCURRENCY = 1;

export function resolveInngestConcurrency(
  rawValue: string | undefined = process.env.INNGEST_CONCURRENCY_LIMIT
): number {
  const trimmed = rawValue?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return DEFAULT_INNGEST_CONCURRENCY;
  }

  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return DEFAULT_INNGEST_CONCURRENCY;
  }

  return parsed;
}

export const INNGEST_CONCURRENCY_LIMIT = resolveInngestConcurrency();

const devSetting = process.env.INNGEST_DEV?.trim();
const devUrl = /^https?:\/\//i.test(devSetting ?? "") ? devSetting : undefined;
const vercelEnv = process.env.VERCEL_ENV?.trim() || null;
const isVercelProduction = vercelEnv === "production";
const rawDevFlag = Boolean(
  devSetting && (/^(1|true)$/i.test(devSetting) || Boolean(devUrl))
);
if (isVercelProduction && rawDevFlag) {
  console.warn(
    JSON.stringify({
      event: "inngest.config.ignored_dev_flag_in_prod",
      message:
        "Ignoring INNGEST_DEV in Vercel production so Inngest Cloud webhooks and event delivery stay active. Remove INNGEST_DEV from Vercel Production environment variables.",
    })
  );
}
const isDev = isVercelProduction
  ? false
  : devSetting
    ? rawDevFlag
    : process.env.NODE_ENV === "development";

export interface InngestRuntimeDiagnostics {
  mode: "cloud" | "dev";
  hasEventKey: boolean;
  hasSigningKey: boolean;
  inngestDevEnvSet: boolean;
  vercelEnv: string | null;
  concurrencyLimit: number;
  cronConcurrencyLimit: number;
}

export function getInngestRuntimeDiagnostics(): InngestRuntimeDiagnostics {
  return {
    mode: isDev ? "dev" : "cloud",
    hasEventKey: Boolean(process.env.INNGEST_EVENT_KEY?.trim()),
    hasSigningKey: Boolean(process.env.INNGEST_SIGNING_KEY?.trim()),
    inngestDevEnvSet: rawDevFlag,
    vercelEnv,
    concurrencyLimit: INNGEST_CONCURRENCY_LIMIT,
    cronConcurrencyLimit: INNGEST_CRON_CONCURRENCY,
  };
}

/**
 * Normalizes a cloud cron tick timestamp against early sub-minute firing skew
 * (e.g. an hourly cron triggered at `17:59:59.500` snaps cleanly to `18:00:00.000`,
 * and a 15-minute cron triggered at `18:14:58.200` snaps to `18:15:00.000`).
 */
export function normalizeCronTickMs(
  rawMs: number,
  intervalMinutes: number
): number {
  if (!Number.isFinite(rawMs) || rawMs <= 0) return Date.now();
  const intervalMs = Math.max(1, Math.floor(intervalMinutes)) * 60 * 1000;
  const remainder = rawMs % intervalMs;
  const snapThresholdMs = Math.min(45_000, Math.floor(intervalMs / 4));
  if (remainder > 0 && intervalMs - remainder <= snapThresholdMs) {
    return rawMs + (intervalMs - remainder);
  }
  return rawMs;
}

const LOCAL_RETRY_PAUSE_MS = 5_000;
const CONNECTIVITY_CODES = new Set(["ECONNREFUSED", "ECONNRESET", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "UND_ERR_CONNECT_TIMEOUT"]);

export function createInngestDevelopmentTransport(
  fetchImpl: typeof fetch = fetch,
  now = Date.now,
) {
  let retryAt = 0;
  const unavailable = (cause?: unknown) => new TypeError(
    "fetch failed: Inngest development server is unreachable. Start it with bun run dev:inngest.",
    { cause },
  );
  const assertAvailable = () => {
    if (now() < retryAt) throw unavailable();
  };
  const fetchEvents = async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!url.pathname.includes("/e/")) return fetchImpl(input, init);
    assertAvailable();
    try {
      return await fetchImpl(input, init);
    } catch (error) {
      const failure = error as { code?: string; cause?: { code?: string } };
      if (!CONNECTIVITY_CODES.has(failure?.code ?? failure?.cause?.code ?? "")) throw error;
      retryAt = now() + LOCAL_RETRY_PAUSE_MS;
      throw unavailable(error);
    }
  };
  return { assertAvailable, fetchEvents: Object.assign(fetchEvents, fetchImpl) };
}

export const inngestDevelopmentTransport = isDev ? createInngestDevelopmentTransport() : null;

export const inngest = new Inngest({
  id: "folio",
  isDev,
  ...(devUrl ? { baseUrl: devUrl } : {}),
  ...(inngestDevelopmentTransport ? { fetch: inngestDevelopmentTransport.fetchEvents } : {}),
  ...(process.env.INNGEST_EVENT_KEY?.trim()
    ? { eventKey: process.env.INNGEST_EVENT_KEY.trim() }
    : {}),
  ...(process.env.INNGEST_SIGNING_KEY?.trim()
    ? { signingKey: process.env.INNGEST_SIGNING_KEY.trim() }
    : {}),
});
