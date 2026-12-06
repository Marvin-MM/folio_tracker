import { jwtVerify } from "jose";
import { describe, expect, it } from "vitest";
import {
  AGENT_JWT_AUDIENCE,
  AGENT_JWT_ISSUER,
  AgentJwtClaimsSchema,
} from "@repo/contracts";
import { UnauthorizedError } from "@repo/core/dal/errors";
import { InMemoryRateLimiter } from "@repo/core/providers/redis/rate-limiter";
import type { AuthenticatedContext } from "@/server/dal/auth-guard";
import { handleAgentTokenPost } from "../handler";

const TEST_SECRET = "web-agent-token-test-secret-32-chars-minimum";

function makeSession(overrides?: Partial<AuthenticatedContext["user"]>): AuthenticatedContext {
  return {
    session: {
      id: "sess-1",
      token: "tok-1",
      userId: overrides?.id ?? "user-1",
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date(),
      updatedAt: new Date(),
      ipAddress: null,
      userAgent: null,
    },
    user: {
      id: "user-1",
      name: "Alice",
      email: "alice@folio.test",
      emailVerified: true,
      image: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      timezone: "Africa/Kampala",
      emailRemindersEnabled: true,
      role: "user",
      isSuspended: false,
      handle: "alice",
      bio: null,
      ...overrides,
    },
  };
}

describe("POST /api/agent/token (Better Auth -> VPS 60s JWT bridge)", () => {
  it("issues a verifiable 60s HS256 JWT with live role and Cache-Control: private, no-store", async () => {
    const fixedNowMs = 1_800_000_000_000;
    const rateLimiter = new InMemoryRateLimiter({ now: () => fixedNowMs });

    const res = await handleAgentTokenPost({
      getSession: async () => makeSession({ id: "user-admin-1", role: "user" }),
      getLiveStatus: async () => ({
        isAdmin: true,
        isSuspended: false,
        email: "alice@folio.test",
        name: "Alice",
        timezone: "Africa/Kampala",
        emailRemindersEnabled: true,
      }),
      rateLimiter,
      jwtConfig: {
        secret: TEST_SECRET,
        nowMs: () => fixedNowMs,
      },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const body = (await res.json()) as { token: string; expiresAtMs: number };
    expect(body.expiresAtMs).toBe(fixedNowMs + 60_000);

    const { payload } = await jwtVerify(
      body.token,
      new TextEncoder().encode(TEST_SECRET),
      {
        issuer: AGENT_JWT_ISSUER,
        audience: AGENT_JWT_AUDIENCE,
        currentDate: new Date(fixedNowMs + 10_000),
      }
    );

    const claims = AgentJwtClaimsSchema.parse(payload);
    expect(claims.sub).toBe("user-admin-1");
    expect(claims.role).toBe("admin");
    expect(claims.timezone).toBe("Africa/Kampala");
    expect(claims.exp - claims.iat).toBe(60);
  });

  it("rejects unauthenticated callers with 401 and suspended users with 403", async () => {
    const unauth = await handleAgentTokenPost({
      getSession: async () => {
        throw new UnauthorizedError();
      },
      jwtConfig: { secret: TEST_SECRET },
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("cache-control")).toBe("private, no-store");

    const suspended = await handleAgentTokenPost({
      getSession: async () => makeSession(),
      getLiveStatus: async () => ({
        isAdmin: false,
        isSuspended: true,
        email: "alice@folio.test",
        name: "Alice",
        timezone: "UTC",
        emailRemindersEnabled: true,
      }),
      rateLimiter: new InMemoryRateLimiter(),
      jwtConfig: { secret: TEST_SECRET },
    });
    expect(suspended.status).toBe(403);
  });

  it("enforces rate limits with 429 + Retry-After and fails closed with 503 if unconfigured", async () => {
    const rateLimiter = new InMemoryRateLimiter({
      policies: {
        agent_token: { maxRequests: 1, windowMs: 60_000, upstashWindow: "1 m" },
      },
    });
    const deps = {
      getSession: async () => makeSession(),
      getLiveStatus: async () => ({
        isAdmin: false,
        isSuspended: false,
        email: "alice@folio.test",
        name: "Alice",
        timezone: "UTC",
        emailRemindersEnabled: true,
      }),
      rateLimiter,
      jwtConfig: { secret: TEST_SECRET },
    };

    const first = await handleAgentTokenPost(deps);
    expect(first.status).toBe(200);

    const second = await handleAgentTokenPost(deps);
    expect(second.status).toBe(429);
    expect(Number(second.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(second.headers.get("cache-control")).toBe("private, no-store");

    const unconfigured = await handleAgentTokenPost({
      ...deps,
      rateLimiter: new InMemoryRateLimiter(),
      jwtConfig: { secret: "", privateKeyPem: "" },
    });
    expect(unconfigured.status).toBe(503);
  });
});
