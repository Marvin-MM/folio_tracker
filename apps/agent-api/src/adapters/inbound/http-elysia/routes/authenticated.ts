import { Elysia } from "elysia";
import { VectorSearchRequestSchema } from "@repo/contracts";
import type { SearchVectorsUseCase } from "../../../../application/ports/inbound/search-vectors-use-case";
import type { TokenVerifierPort } from "../../../../application/ports/outbound/token-verifier-port";
import { AgentValidationError } from "../../../../domain/errors/agent-errors";
import { createAuthPlugin } from "../auth-plugin";

export function createAuthenticatedRoutes(deps: {
  tokenVerifier: TokenVerifierPort;
  searchVectors: SearchVectorsUseCase;
}) {
  return new Elysia({ name: "agent-authenticated-routes" })
    .use(createAuthPlugin(deps.tokenVerifier))
    .get("/v1/auth/me", ({ verifiedUser, set }) => {
      set.headers["cache-control"] = "private, no-store";
      return {
        ok: true,
        user: verifiedUser,
      };
    })
    .post("/v1/search/vectors", async ({ verifiedUser, body, set }) => {
      const parsed = VectorSearchRequestSchema.safeParse(body);
      if (!parsed.success) {
        throw new AgentValidationError(
          parsed.error.issues[0]?.message ?? "Invalid vector search request."
        );
      }

      const hits = await deps.searchVectors.execute(
        verifiedUser.userId,
        parsed.data
      );
      set.headers["cache-control"] = "private, no-store";
      return { ok: true, hits };
    });
}
