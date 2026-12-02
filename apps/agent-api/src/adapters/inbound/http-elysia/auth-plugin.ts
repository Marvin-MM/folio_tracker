import { cors } from "@elysiajs/cors";
import { Elysia } from "elysia";
import type { TokenVerifierPort } from "../../../application/ports/outbound/token-verifier-port";
import type { VerifiedAgentUser } from "../../../domain/entities/verified-user";
import { AgentAuthError } from "../../../domain/errors/agent-errors";

export function parseAllowedOrigins(
  rawOrigin: string | undefined = process.env.WEB_APP_ORIGIN
): string[] {
  const raw = rawOrigin?.trim();
  if (!raw) {
    return ["http://localhost:3000"];
  }

  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && item !== "*")
    .map((item) => {
      try {
        return new URL(item).origin;
      } catch {
        return "";
      }
    })
    .filter(Boolean);
}

export function createCorsPlugin(rawOrigin?: string) {
  const allowedOrigins = parseAllowedOrigins(rawOrigin);
  return cors({
    origin: allowedOrigins,
    methods: ["GET", "POST", "DELETE", "OPTIONS"],
    allowedHeaders: ["Authorization", "Content-Type"],
    exposeHeaders: ["X-Request-Id", "X-Agent-Thread-Id"],
    credentials: false,
    maxAge: 600,
  });
}

function extractBearerToken(authHeader: string | null): string | null {
  if (!authHeader) return null;
  const match = /^Bearer\s+([^\s]+)$/i.exec(authHeader.trim());
  return match?.[1] ?? null;
}

/**
 * Inbound Elysia authentication plugin that verifies short-lived Better Auth
 * JWTs via `TokenVerifierPort` and attaches an immutable `verifiedUser`.
 */
export function createAuthPlugin(tokenVerifier: TokenVerifierPort) {
  return new Elysia({ name: "agent-jwt-auth" }).derive(
    { as: "scoped" },
    async ({ request }): Promise<{ verifiedUser: VerifiedAgentUser }> => {
      const token = extractBearerToken(request.headers.get("authorization"));
      if (!token) {
        throw new AgentAuthError("Missing Bearer authentication token.");
      }
      const verifiedUser = await tokenVerifier.verifyBearerToken(token);
      return { verifiedUser };
    }
  );
}
