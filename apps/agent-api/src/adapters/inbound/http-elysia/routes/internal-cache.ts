import { Elysia } from "elysia";
import type { BustRegistryCacheUseCase } from "../../../../application/ports/inbound/bust-registry-cache-use-case";
import { createInternalAuthPlugin } from "../internal-auth-plugin";

export function createInternalCacheRoute(
  bustCache: BustRegistryCacheUseCase,
  internalSecret?: string
) {
  return new Elysia({ name: "agent-internal-cache-route" })
    .use(createInternalAuthPlugin(internalSecret))
    .post("/v1/internal/cache-bust", ({ set }) => {
      const result = bustCache.execute();
      set.headers["cache-control"] = "private, no-store";
      return {
        ok: true,
        result,
      };
    });
}
