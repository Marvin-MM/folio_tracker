import { timingSafeEqual } from "node:crypto";
import { Elysia } from "elysia";
import { InternalAuthError } from "../../../domain/errors/agent-errors";

function safeSecretMatch(provided: string, expected: string): boolean {
  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(providedBuf, expectedBuf);
}

/**
 * Protects internal server-to-server routes (e.g. `POST /v1/internal/index`)
 * with constant-time validation of `x-agent-internal-secret`. Fails closed if unset.
 */
export function createInternalAuthPlugin(configuredSecret?: string) {
  return new Elysia({ name: "agent-internal-auth" }).onBeforeHandle(
    { as: "scoped" },
    ({ request }) => {
      const expected = (
        configuredSecret ?? process.env.AGENT_INTERNAL_SECRET
      )?.trim();

      if (!expected) {
        throw new InternalAuthError(
          "Internal indexing secret is not configured.",
          503
        );
      }

      const provided = request.headers.get("x-agent-internal-secret")?.trim();
      if (!provided || !safeSecretMatch(provided, expected)) {
        throw new InternalAuthError(
          "Invalid or missing internal service secret.",
          401
        );
      }
    }
  );
}
