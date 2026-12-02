import type {
  ProactiveCooldownDecision,
  RateLimitHeaderSnapshot,
} from "../entities/routing";

export const PROACTIVE_REMAINING_TOKENS_THRESHOLD = 1_800;
export const PROACTIVE_REMAINING_REQUESTS_THRESHOLD = 1;
export const MIN_PROACTIVE_COOLDOWN_SECONDS = 5;
export const MAX_PROACTIVE_COOLDOWN_SECONDS = 300;
export const DEFAULT_PROACTIVE_COOLDOWN_SECONDS = 60;
export const MIN_429_COOLDOWN_SECONDS = 90;
export const CIRCUIT_BREAKER_FAILURE_THRESHOLD = 3;
export const CIRCUIT_BREAKER_FAILURE_WINDOW_SECONDS = 60;
export const CIRCUIT_BREAKER_ERROR_COOLDOWN_SECONDS = 90;

function parseFiniteInt(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Parses provider reset headers across Groq Go-duration (`"1m12.5s"`, `"6s"`, `"450ms"`),
 * relative numeric seconds (`"12"`), Unix epoch seconds (`"1796131682"`), and HTTP dates.
 */
export function parseResetHeaderToSeconds(
  raw: string | null | undefined,
  nowMs: number = Date.now()
): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Go/Groq style duration: e.g. "2m30s", "6.5s", "450ms", "1h2m3s"
  const durationPattern =
    /^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m(?!s))?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?$/i;
  const durationMatch = durationPattern.exec(trimmed);
  if (
    durationMatch &&
    (durationMatch[1] ||
      durationMatch[2] ||
      durationMatch[3] ||
      durationMatch[4])
  ) {
    const hours = Number.parseFloat(durationMatch[1] ?? "0");
    const minutes = Number.parseFloat(durationMatch[2] ?? "0");
    const seconds = Number.parseFloat(durationMatch[3] ?? "0");
    const millis = Number.parseFloat(durationMatch[4] ?? "0");
    const totalSec = hours * 3600 + minutes * 60 + seconds + millis / 1000;
    return Number.isFinite(totalSec) ? Math.ceil(totalSec) : null;
  }

  // Plain numeric seconds OR Unix epoch timestamp
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const numeric = Number.parseFloat(trimmed);
    if (!Number.isFinite(numeric)) return null;
    if (numeric > 1_000_000_000) {
      // Epoch seconds (or ms if > 1e12)
      const targetMs = numeric > 1_000_000_000_000 ? numeric : numeric * 1000;
      return Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
    }
    return Math.ceil(numeric);
  }

  // HTTP-date format (RFC 7231 Retry-After)
  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    return Math.max(0, Math.ceil((parsedDateMs - nowMs) / 1000));
  }

  return null;
}

export function parseRateLimitHeaders(
  headerGetter: (name: string) => string | null,
  nowMs: number = Date.now()
): RateLimitHeaderSnapshot {
  return {
    remainingRequests: parseFiniteInt(
      headerGetter("x-ratelimit-remaining-requests")
    ),
    remainingTokens: parseFiniteInt(
      headerGetter("x-ratelimit-remaining-tokens")
    ),
    resetRequestsSec: parseResetHeaderToSeconds(
      headerGetter("x-ratelimit-reset-requests"),
      nowMs
    ),
    resetTokensSec: parseResetHeaderToSeconds(
      headerGetter("x-ratelimit-reset-tokens"),
      nowMs
    ),
    resetGenericSec: parseResetHeaderToSeconds(
      headerGetter("x-ratelimit-reset"),
      nowMs
    ),
    retryAfterSec: parseResetHeaderToSeconds(
      headerGetter("retry-after"),
      nowMs
    ),
  };
}

function clampCooldown(seconds: number): number {
  return Math.max(
    MIN_PROACTIVE_COOLDOWN_SECONDS,
    Math.min(MAX_PROACTIVE_COOLDOWN_SECONDS, Math.ceil(seconds))
  );
}

export function evaluateProactiveThrottle(
  snapshot: RateLimitHeaderSnapshot
): ProactiveCooldownDecision {
  const lowTokens =
    snapshot.remainingTokens !== null &&
    snapshot.remainingTokens < PROACTIVE_REMAINING_TOKENS_THRESHOLD;
  const lowRequests =
    snapshot.remainingRequests !== null &&
    snapshot.remainingRequests <= PROACTIVE_REMAINING_REQUESTS_THRESHOLD;

  if (!lowTokens && !lowRequests) {
    return {
      shouldCooldown: false,
      ttlSeconds: 0,
      reason: "healthy",
    };
  }

  const candidateResets = [
    lowTokens ? snapshot.resetTokensSec : null,
    lowRequests ? snapshot.resetRequestsSec : null,
    snapshot.resetGenericSec,
    snapshot.retryAfterSec,
  ].filter((v): v is number => v !== null && v > 0);

  const ttlSeconds = clampCooldown(
    candidateResets.length > 0
      ? Math.max(...candidateResets)
      : DEFAULT_PROACTIVE_COOLDOWN_SECONDS
  );

  const reasons: string[] = [];
  if (lowTokens) {
    reasons.push(`remaining_tokens=${snapshot.remainingTokens}`);
  }
  if (lowRequests) {
    reasons.push(`remaining_requests=${snapshot.remainingRequests}`);
  }

  return {
    shouldCooldown: true,
    ttlSeconds,
    reason: `proactive_throttle(${reasons.join(",")})`,
  };
}

export function computeErrorCooldownSeconds(params: {
  statusCode?: number;
  retryAfterSec?: number | null;
  recentFailureCount: number;
}): { openCircuit: boolean; ttlSeconds: number; reason: string } {
  if (params.statusCode === 429) {
    const ttlSeconds = Math.max(
      MIN_429_COOLDOWN_SECONDS,
      params.retryAfterSec ?? 0
    );
    return {
      openCircuit: true,
      ttlSeconds,
      reason: `http_429(retry_after=${params.retryAfterSec ?? "none"})`,
    };
  }

  if (params.recentFailureCount >= CIRCUIT_BREAKER_FAILURE_THRESHOLD) {
    return {
      openCircuit: true,
      ttlSeconds: CIRCUIT_BREAKER_ERROR_COOLDOWN_SECONDS,
      reason: `consecutive_failures(${params.recentFailureCount}_in_${CIRCUIT_BREAKER_FAILURE_WINDOW_SECONDS}s)`,
    };
  }

  return {
    openCircuit: false,
    ttlSeconds: 0,
    reason: "below_threshold",
  };
}
