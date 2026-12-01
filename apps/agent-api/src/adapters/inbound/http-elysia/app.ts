import { Elysia } from "elysia";
import type { HealthCheckUseCase } from "../../../application/ports/inbound/health-check-use-case";
import type { IndexEntityUseCase } from "../../../application/ports/inbound/index-entity-use-case";
import type { SearchVectorsUseCase } from "../../../application/ports/inbound/search-vectors-use-case";
import type { TokenVerifierPort } from "../../../application/ports/outbound/token-verifier-port";
import { AgentDomainError } from "../../../domain/errors/agent-errors";
import { createCorsPlugin } from "./auth-plugin";
import { createAuthenticatedRoutes } from "./routes/authenticated";
import { createHealthRoute } from "./routes/health";
import { createInternalIndexRoute } from "./routes/internal-index";

export interface AgentHttpAppDeps {
  readonly tokenVerifier: TokenVerifierPort;
  readonly indexEntity: IndexEntityUseCase;
  readonly searchVectors: SearchVectorsUseCase;
  readonly healthCheck: HealthCheckUseCase;
  readonly webAppOrigin?: string;
  readonly internalSecret?: string;
}

export function createAgentApp(deps: AgentHttpAppDeps) {
  return new Elysia({ name: "folio-agent-api" })
    .use(createCorsPlugin(deps.webAppOrigin))
    .onError(({ code, error, set }) => {
      set.headers["cache-control"] = "private, no-store";
      if (error instanceof AgentDomainError) {
        set.status = error.statusCode;
        return {
          ok: false,
          error: {
            code: error.code,
            message: error.message,
          },
        };
      }
      if (code === "NOT_FOUND") {
        set.status = 404;
        return {
          ok: false,
          error: {
            code: "NOT_FOUND",
            message: "Route not found.",
          },
        };
      }
      if (code === "PARSE" || code === "VALIDATION") {
        set.status = 400;
        return {
          ok: false,
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid request payload.",
          },
        };
      }
      set.status = 500;
      return {
        ok: false,
        error: {
          code: "INTERNAL_ERROR",
          message: "Unexpected agent runtime error.",
        },
      };
    })
    .use(createHealthRoute(deps.healthCheck))
    .use(createInternalIndexRoute(deps.indexEntity, deps.internalSecret))
    .use(
      createAuthenticatedRoutes({
        tokenVerifier: deps.tokenVerifier,
        searchVectors: deps.searchVectors,
      })
    );
}

export type AgentHttpApp = ReturnType<typeof createAgentApp>;
