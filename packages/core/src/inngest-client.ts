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
const isDev = devSetting ? /^(1|true)$/i.test(devSetting) || Boolean(devUrl) : process.env.NODE_ENV === "development";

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
