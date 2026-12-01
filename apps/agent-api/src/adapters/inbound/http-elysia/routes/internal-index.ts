import { Elysia } from "elysia";
import { IndexWorkspaceEntityRequestSchema } from "@repo/contracts";
import type { IndexEntityUseCase } from "../../../../application/ports/inbound/index-entity-use-case";
import { AgentValidationError } from "../../../../domain/errors/agent-errors";
import { createInternalAuthPlugin } from "../internal-auth-plugin";

export function createInternalIndexRoute(
  indexEntity: IndexEntityUseCase,
  internalSecret?: string
) {
  return new Elysia({ name: "agent-internal-index-route" })
    .use(createInternalAuthPlugin(internalSecret))
    .post("/v1/internal/index", async ({ body, set }) => {
      const parsed = IndexWorkspaceEntityRequestSchema.safeParse(body);
      if (!parsed.success) {
        throw new AgentValidationError(
          parsed.error.issues[0]?.message ?? "Invalid indexing payload."
        );
      }

      const result = await indexEntity.execute(parsed.data);
      set.headers["cache-control"] = "private, no-store";
      return { ok: true, result };
    });
}
