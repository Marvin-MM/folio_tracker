import { DalError } from "@repo/core/dal/errors";
import { Elysia } from "elysia";
import type { BustRegistryCacheUseCase } from "../../../application/ports/inbound/bust-registry-cache-use-case";
import type { HealthCheckUseCase } from "../../../application/ports/inbound/health-check-use-case";
import type { IndexEntityUseCase } from "../../../application/ports/inbound/index-entity-use-case";
import type { ManageCircuitBreakersUseCase } from "../../../application/ports/inbound/manage-circuit-breakers-use-case";
import type { ProbeModelUseCase } from "../../../application/ports/inbound/probe-model-use-case";
import type { SearchVectorsUseCase } from "../../../application/ports/inbound/search-vectors-use-case";
import type { TokenVerifierPort } from "../../../application/ports/outbound/token-verifier-port";
import type { ProposalLifecycleService } from "../../../application/services/proposal-lifecycle-service";
import type { RunAgentTurnUseCase } from "../../../application/services/run-agent-turn-use-case";
import type { ThreadService } from "../../../application/services/thread-service";
import { AgentDomainError } from "../../../domain/errors/agent-errors";
import { createCorsPlugin } from "./auth-plugin";
import { createAdminRoutes } from "./routes/admin";
import { createAuthenticatedRoutes } from "./routes/authenticated";
import { createChatRoutes } from "./routes/chat";
import { createHealthRoute } from "./routes/health";
import { createInternalCacheRoute } from "./routes/internal-cache";
import { createInternalIndexRoute } from "./routes/internal-index";

export interface AgentHttpAppDeps {
  readonly tokenVerifier: TokenVerifierPort;
  readonly indexEntity: IndexEntityUseCase;
  readonly searchVectors: SearchVectorsUseCase;
  readonly healthCheck: HealthCheckUseCase;
  readonly probeModel?: ProbeModelUseCase;
  readonly manageCircuitBreakers?: ManageCircuitBreakersUseCase;
  readonly bustRegistryCache?: BustRegistryCacheUseCase;
  readonly runAgentTurn?: RunAgentTurnUseCase;
  readonly proposals?: ProposalLifecycleService;
  readonly threads?: ThreadService;
  readonly saveAssistantAutoApply?: (userId: string, checked: boolean) => Promise<boolean>;
  readonly webAppOrigin?: string;
  readonly internalSecret?: string;
}

export function createAgentApp(deps: AgentHttpAppDeps) {
  const app = new Elysia({ name: "folio-agent-api" })
    .use(createCorsPlugin(deps.webAppOrigin))
    .onError(({ code, error, set }) => {
      set.headers["cache-control"] = "private, no-store";
      if (error instanceof AgentDomainError || error instanceof DalError) {
        set.status = error.statusCode;
        return {
          ok: false,
          error: {
            code: error.code,
            message: error.message,
            ...(error instanceof AgentDomainError && error.details ? { details: error.details } : {}),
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

  if (deps.bustRegistryCache) {
    app.use(
      createInternalCacheRoute(deps.bustRegistryCache, deps.internalSecret)
    );
  }

  if (deps.probeModel && deps.manageCircuitBreakers) {
    app.use(
      createAdminRoutes({
        tokenVerifier: deps.tokenVerifier,
        probeModel: deps.probeModel,
        manageCircuitBreakers: deps.manageCircuitBreakers,
      })
    );
  }

  if (deps.runAgentTurn && deps.proposals && deps.threads) {
    app.use(
      createChatRoutes({
        tokenVerifier: deps.tokenVerifier,
        runAgentTurn: deps.runAgentTurn,
        proposals: deps.proposals,
        threads: deps.threads,
        saveAssistantAutoApply: deps.saveAssistantAutoApply,
      })
    );
  }

  return app;
}

export type AgentHttpApp = ReturnType<typeof createAgentApp>;
