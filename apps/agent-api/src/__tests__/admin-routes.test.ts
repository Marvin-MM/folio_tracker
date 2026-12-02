import { SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";
import { AGENT_JWT_AUDIENCE, AGENT_JWT_ISSUER } from "@repo/contracts";
import { createAgentApp } from "../adapters/inbound/http-elysia/app";
import { JoseJwtVerifier } from "../adapters/outbound/auth/jose-jwt-verifier";
import { NodeSha256Hasher } from "../adapters/outbound/crypto/node-sha256-hasher";
import { DeterministicTestEmbeddingAdapter } from "../adapters/outbound/embeddings/deterministic-test-embedding-adapter";
import { RedisCircuitBreakerAdapter } from "../adapters/outbound/redis";
import { BustRegistryCacheService } from "../application/services/bust-registry-cache-service";
import { HealthService } from "../application/services/health-service";
import { IndexEntityService } from "../application/services/index-entity-service";
import { ManageCircuitBreakersService } from "../application/services/manage-circuit-breakers-service";
import { SearchVectorsService } from "../application/services/search-vectors-service";
import type { AiRegistryPort } from "../application/ports/outbound/ai-registry-port";
import type { LlmGatewayPort } from "../application/ports/outbound/llm-gateway-port";
import type { VectorStorePort } from "../application/ports/outbound/vector-store-port";

const SECRET = "phase2-admin-route-jwt-secret-min-32-chars-ok";
const INTERNAL_SECRET = "phase2-internal-cache-bust-secret";

async function mintToken(role: "user" | "admin") {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({ role, timezone: "UTC" })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(role === "admin" ? "admin-user-1" : "regular-user-1")
    .setIssuer(AGENT_JWT_ISSUER)
    .setAudience(AGENT_JWT_AUDIENCE)
    .setJti("01PHASE2ADMINTEST000000001")
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .sign(new TextEncoder().encode(SECRET));
}

describe("apps/agent-api Phase 2 Admin RBAC & Cache-Bust Routes", () => {
  it("enforces admin role on /v1/admin/* (401 unauth, 403 user, 200 admin) and internal secret on /v1/internal/cache-bust", async () => {
    const vectorStore: VectorStorePort = {
      async getExistingMeta() {
        return null;
      },
      async upsertDocument() {
        return { id: "e1" };
      },
      async deleteDocument() {
        return true;
      },
      async searchUserDocuments() {
        return [];
      },
      async healthCheck() {
        return true;
      },
    };
    const embeddings = new DeterministicTestEmbeddingAdapter();
    const circuitBreaker = new RedisCircuitBreakerAdapter({ kind: "memory" });
    await circuitBreaker.setCooldown({
      credentialId: "cred-1",
      modelId: "qwen/qwen3.8-27b",
      ttlSeconds: 60,
      reason: "test_cooldown",
    });

    const bustRegistrySpy = vi.fn();
    const bustFactorySpy = vi.fn();
    const aiRegistry: AiRegistryPort = {
      async getSnapshot() {
        throw new Error("not used");
      },
      async getModelTarget() {
        return null;
      },
      async decryptCredentialKey() {
        return "";
      },
      async recordModelProbeResult() {},
      bustCache: bustRegistrySpy,
    };
    const llmGateway: LlmGatewayPort = {
      async selectCandidates() {
        return [];
      },
      async streamWithFailover() {
        throw new Error("not used");
      },
      async generateWithFailover() {
        throw new Error("not used");
      },
      async probeModel() {
        return {
          modelRowId: "mod-1",
          providerSlug: "groq",
          modelId: "qwen/qwen3.8-27b",
          credentialId: "cred-1",
          status: "healthy",
          latencyMs: 120,
          httpOk: true,
          structuredJsonOk: true,
          toolCallingOk: true,
          clientToolSchemaOk: true,
          probedAtMs: Date.now(),
        };
      },
      bustProviderCache: bustFactorySpy,
    };

    const app = createAgentApp({
      tokenVerifier: new JoseJwtVerifier({ secret: SECRET }),
      indexEntity: new IndexEntityService({
        embeddings,
        vectorStore,
        hasher: new NodeSha256Hasher(),
      }),
      searchVectors: new SearchVectorsService({ embeddings, vectorStore }),
      healthCheck: new HealthService({ vectorStore, embeddings }),
      probeModel: {
        execute: (input) => llmGateway.probeModel(input),
      },
      manageCircuitBreakers: new ManageCircuitBreakersService(circuitBreaker),
      bustRegistryCache: new BustRegistryCacheService({
        aiRegistry,
        llmGateway,
      }),
      internalSecret: INTERNAL_SECRET,
    });

    const userToken = await mintToken("user");
    const adminToken = await mintToken("admin");

    // 1. Unauthenticated -> 401
    const unauthRes = await app.handle(
      new Request("http://localhost/v1/admin/circuit-breakers")
    );
    expect(unauthRes.status).toBe(401);

    // 2. Non-admin user -> 403 Forbidden
    const userCbRes = await app.handle(
      new Request("http://localhost/v1/admin/circuit-breakers", {
        headers: { authorization: `Bearer ${userToken}` },
      })
    );
    expect(userCbRes.status).toBe(403);

    const userProbeRes = await app.handle(
      new Request("http://localhost/v1/admin/probe-model", {
        method: "POST",
        headers: {
          authorization: `Bearer ${userToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ modelRowId: "mod-1" }),
      })
    );
    expect(userProbeRes.status).toBe(403);

    // 3. Admin JWT -> 200 OK
    const adminCbRes = await app.handle(
      new Request("http://localhost/v1/admin/circuit-breakers", {
        headers: { authorization: `Bearer ${adminToken}` },
      })
    );
    expect(adminCbRes.status).toBe(200);
    const cbJson = (await adminCbRes.json()) as {
      ok: boolean;
      snapshot: { cooldowns: Array<{ credentialId: string }> };
    };
    expect(cbJson.ok).toBe(true);
    expect(cbJson.snapshot.cooldowns).toHaveLength(1);

    const adminProbeRes = await app.handle(
      new Request("http://localhost/v1/admin/probe-model", {
        method: "POST",
        headers: {
          authorization: `Bearer ${adminToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ modelRowId: "mod-1" }),
      })
    );
    expect(adminProbeRes.status).toBe(200);

    // Reset cooldown via admin endpoint
    const resetRes = await app.handle(
      new Request("http://localhost/v1/admin/circuit-breakers/reset", {
        method: "POST",
        headers: {
          authorization: `Bearer ${adminToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ resetAll: true }),
      })
    );
    expect(resetRes.status).toBe(200);
    expect(await circuitBreaker.getActiveCooldowns()).toHaveLength(0);

    // 4. Internal cache-bust requires x-agent-internal-secret
    const badBust = await app.handle(
      new Request("http://localhost/v1/internal/cache-bust", {
        method: "POST",
      })
    );
    expect(badBust.status).toBe(401);

    const okBust = await app.handle(
      new Request("http://localhost/v1/internal/cache-bust", {
        method: "POST",
        headers: { "x-agent-internal-secret": INTERNAL_SECRET },
      })
    );
    expect(okBust.status).toBe(200);
    expect(bustRegistrySpy).toHaveBeenCalledTimes(1);
    expect(bustFactorySpy).toHaveBeenCalledTimes(1);
  });
});
