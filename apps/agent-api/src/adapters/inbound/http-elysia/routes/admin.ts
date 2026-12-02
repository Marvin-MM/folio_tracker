import { Elysia } from "elysia";
import {
  ProbeModelRequestSchema,
  ResetCircuitBreakerRequestSchema,
} from "@repo/contracts";
import type { ManageCircuitBreakersUseCase } from "../../../../application/ports/inbound/manage-circuit-breakers-use-case";
import type { ProbeModelUseCase } from "../../../../application/ports/inbound/probe-model-use-case";
import type { TokenVerifierPort } from "../../../../application/ports/outbound/token-verifier-port";
import {
  AdminForbiddenError,
  AgentValidationError,
} from "../../../../domain/errors/agent-errors";
import { createAuthPlugin } from "../auth-plugin";

export function createAdminRoutes(deps: {
  tokenVerifier: TokenVerifierPort;
  probeModel: ProbeModelUseCase;
  manageCircuitBreakers: ManageCircuitBreakersUseCase;
}) {
  return new Elysia({ name: "agent-admin-routes" })
    .use(createAuthPlugin(deps.tokenVerifier))
    .onBeforeHandle({ as: "scoped" }, ({ verifiedUser }) => {
      if (!verifiedUser || verifiedUser.role !== "admin") {
        throw new AdminForbiddenError(
          "Administrator role is required to access AI Control Plane endpoints."
        );
      }
    })
    .post("/v1/admin/probe-model", async ({ body, request, set }) => {
      const parsed = ProbeModelRequestSchema.safeParse(body);
      if (!parsed.success) {
        throw new AgentValidationError(
          parsed.error.issues[0]?.message ?? "Invalid model probe payload."
        );
      }

      const result = await deps.probeModel.execute(parsed.data, request.signal);
      set.headers["cache-control"] = "private, no-store";
      return {
        ok: true,
        result,
      };
    })
    .get("/v1/admin/circuit-breakers", async ({ set }) => {
      const snapshot = await deps.manageCircuitBreakers.listSnapshot();
      set.headers["cache-control"] = "private, no-store";
      return {
        ok: true,
        snapshot,
      };
    })
    .post("/v1/admin/circuit-breakers/reset", async ({ body, set }) => {
      const parsed = ResetCircuitBreakerRequestSchema.safeParse(body);
      if (!parsed.success) {
        throw new AgentValidationError(
          parsed.error.issues[0]?.message ??
            "Invalid circuit-breaker reset payload."
        );
      }

      const result = await deps.manageCircuitBreakers.reset(parsed.data);
      set.headers["cache-control"] = "private, no-store";
      return {
        ok: true,
        result,
      };
    });
}
