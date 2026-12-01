import { Elysia } from "elysia";
import type { HealthCheckUseCase } from "../../../../application/ports/inbound/health-check-use-case";

export function createHealthRoute(healthCheck: HealthCheckUseCase) {
  return new Elysia({ name: "agent-health-route" }).get(
    "/health",
    async ({ set }) => {
      const report = await healthCheck.execute();
      set.headers["cache-control"] = "no-store";
      set.status = report.status === "healthy" ? 200 : 503;
      return report;
    }
  );
}
