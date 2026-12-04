import { exportPKCS8, exportSPKI, generateKeyPair, SignJWT } from "jose";
import { describe, expect, it } from "vitest";
import { AGENT_JWT_AUDIENCE, AGENT_JWT_ISSUER } from "@repo/contracts";
import { createAgentApp } from "../adapters/inbound/http-elysia/app";
import { JoseJwtVerifier, resolveAgentAccountRole, type JoseJwtVerifierConfig } from "../adapters/outbound/auth/jose-jwt-verifier";
import { NodeSha256Hasher } from "../adapters/outbound/crypto/node-sha256-hasher";
import { DeterministicTestEmbeddingAdapter } from "../adapters/outbound/embeddings/deterministic-test-embedding-adapter";
import { HealthService } from "../application/services/health-service";
import { IndexEntityService } from "../application/services/index-entity-service";
import { SearchVectorsService } from "../application/services/search-vectors-service";
import type { VectorStorePort } from "../application/ports/outbound/vector-store-port";

const TEST_HS256_SECRET = "test-agent-jwt-secret-at-least-32-characters-long";
const TEST_INTERNAL_SECRET = "test-internal-indexing-secret-value";

function createInMemoryVectorStoreStub(): VectorStorePort {
  return {
    async getExistingMeta() {
      return null;
    },
    async upsertDocument() {
      return { id: "emb-1" };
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
}

function buildTestApp(verifierConfig: JoseJwtVerifierConfig) {
  const embeddings = new DeterministicTestEmbeddingAdapter();
  const vectorStore = createInMemoryVectorStoreStub();
  const hasher = new NodeSha256Hasher();
  const tokenVerifier = new JoseJwtVerifier(verifierConfig);

  return createAgentApp({
    tokenVerifier,
    indexEntity: new IndexEntityService({ embeddings, vectorStore, hasher }),
    searchVectors: new SearchVectorsService({ embeddings, vectorStore }),
    healthCheck: new HealthService({ vectorStore, embeddings }),
    webAppOrigin: "https://folio.renult.xyz",
    internalSecret: TEST_INTERNAL_SECRET,
  });
}

async function mintHs256Token(overrides: {
  secret?: string;
  sub?: string;
  role?: "user" | "admin";
  timezone?: string;
  iss?: string;
  aud?: string;
  expOffsetSec?: number;
} = {}) {
  const nowSec = Math.floor(Date.now() / 1000);
  const key = new TextEncoder().encode(overrides.secret ?? TEST_HS256_SECRET);
  return new SignJWT({
    role: overrides.role ?? "user",
    timezone: overrides.timezone ?? "Africa/Kampala",
  })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setSubject(overrides.sub ?? "user-123")
    .setIssuer(overrides.iss ?? AGENT_JWT_ISSUER)
    .setAudience(overrides.aud ?? AGENT_JWT_AUDIENCE)
    .setJti("01JTESTTOKENID000000000001")
    .setIssuedAt(nowSec)
    .setExpirationTime(nowSec + (overrides.expOffsetSec ?? 60))
    .sign(key);
}

describe("apps/agent-api JWT auth plugin, CORS, internal auth, and health", () => {
  it("returns a temporary service error when valid credentials cannot be reauthorized", async () => {
    const token = await mintHs256Token({ role: "admin" });
    const app = buildTestApp({ secret: TEST_HS256_SECRET, resolveAccount: async () => {
      throw new Error("Unavailable account database");
    } });
    const response = await app.handle(new Request("http://localhost/v1/auth/me", {
      headers: { authorization: `Bearer ${token}` },
    }));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: "ACCOUNT_LOOKUP_UNAVAILABLE" } });
  });
  it("applies current suspension and role to already-issued agent tokens", async () => {
    const token = await mintHs256Token({ role: "admin" });
    let isSuspended = false;
    const verifier = new JoseJwtVerifier({
      secret: TEST_HS256_SECRET,
      resolveAccount: async () => ({ role: "user", timezone: "UTC", isSuspended }),
    });
    await expect(verifier.verifyBearerToken(token)).resolves.toMatchObject({ role: "user", timezone: "UTC" });
    isSuspended = true;
    await expect(verifier.verifyBearerToken(token)).rejects.toThrow("This account cannot use the agent.");
  });

  it("requires a verified live administrator on the current allowlist", async () => {
    const account = { role: "admin", email: "admin@example.com", emailVerified: true, timezone: "UTC", isSuspended: false };
    let allowlist = "admin@example.com";
    const verifier = new JoseJwtVerifier({ secret: TEST_HS256_SECRET,
      resolveAccount: async () => ({ ...account, role: resolveAgentAccountRole(account, allowlist) }),
    });
    const token = await mintHs256Token({ role: "admin" });
    await expect(verifier.verifyBearerToken(token)).resolves.toMatchObject({ role: "admin" });
    allowlist = "";
    await expect(verifier.verifyBearerToken(token)).resolves.toMatchObject({ role: "user" });
    allowlist = "admin@example.com";
    account.emailVerified = false;
    await expect(verifier.verifyBearerToken(token)).resolves.toMatchObject({ role: "user" });
  });

  it("accepts a valid short-lived HS256 JWT and attaches immutable verifiedUser", async () => {
    const app = buildTestApp({ secret: TEST_HS256_SECRET });
    const token = await mintHs256Token({
      sub: "user-alice",
      role: "admin",
      timezone: "America/New_York",
    });

    const response = await app.handle(
      new Request("http://localhost/v1/auth/me", {
        headers: {
          authorization: `Bearer ${token}`,
          origin: "https://folio.renult.xyz",
        },
      })
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe(
      "https://folio.renult.xyz"
    );
    expect(response.headers.get("cache-control")).toBe("private, no-store");

    const body = (await response.json()) as {
      ok: boolean;
      user: { userId: string; role: string; timezone: string; jti: string };
    };
    expect(body.ok).toBe(true);
    expect(body.user.userId).toBe("user-alice");
    expect(body.user.role).toBe("admin");
    expect(body.user.timezone).toBe("America/New_York");
  });

  it("supports asymmetric Ed25519 (EdDSA) verification when publicKeyPem is configured", async () => {
    const { privateKey, publicKey } = await generateKeyPair("EdDSA", {
      extractable: true,
    });
    const publicKeyPem = await exportSPKI(publicKey);
    const privateKeyPem = await exportPKCS8(privateKey);
    expect(privateKeyPem).toContain("BEGIN PRIVATE KEY");

    const app = buildTestApp({ publicKeyPem });
    const nowSec = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({
      role: "user",
      timezone: "UTC",
    })
      .setProtectedHeader({ alg: "EdDSA", typ: "JWT" })
      .setSubject("user-ed25519")
      .setIssuer(AGENT_JWT_ISSUER)
      .setAudience(AGENT_JWT_AUDIENCE)
      .setJti("01JED25519JTI0000000000001")
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 60)
      .sign(privateKey);

    const response = await app.handle(
      new Request("http://localhost/v1/auth/me", {
        headers: { authorization: `Bearer ${token}` },
      })
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { user: { userId: string } };
    expect(body.user.userId).toBe("user-ed25519");
  });

  it("rejects missing, invalid-signature, expired, and wrong-audience JWTs with 401", async () => {
    const app = buildTestApp({ secret: TEST_HS256_SECRET });

    const missing = await app.handle(new Request("http://localhost/v1/auth/me"));
    expect(missing.status).toBe(401);

    const wrongSig = await mintHs256Token({
      secret: "completely-different-secret-key-32-chars-minimum",
    });
    const wrongSigRes = await app.handle(
      new Request("http://localhost/v1/auth/me", {
        headers: { authorization: `Bearer ${wrongSig}` },
      })
    );
    expect(wrongSigRes.status).toBe(401);

    const expired = await mintHs256Token({ expOffsetSec: -120 });
    const expiredRes = await app.handle(
      new Request("http://localhost/v1/auth/me", {
        headers: { authorization: `Bearer ${expired}` },
      })
    );
    expect(expiredRes.status).toBe(401);

    const wrongAud = await mintHs256Token({ aud: "other-service" });
    const wrongAudRes = await app.handle(
      new Request("http://localhost/v1/auth/me", {
        headers: { authorization: `Bearer ${wrongAud}` },
      })
    );
    expect(wrongAudRes.status).toBe(401);

    const wrongIss = await mintHs256Token({ iss: "evil-origin" });
    const wrongIssRes = await app.handle(
      new Request("http://localhost/v1/auth/me", {
        headers: { authorization: `Bearer ${wrongIss}` },
      })
    );
    expect(wrongIssRes.status).toBe(401);
  });

  it("does not reflect disallowed CORS origins", async () => {
    const app = buildTestApp({ secret: TEST_HS256_SECRET });
    const res = await app.handle(
      new Request("http://localhost/health", {
        headers: { origin: "https://evil.example.com" },
      })
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).not.toBe(
      "https://evil.example.com"
    );
  });

  it("protects POST /v1/internal/index with AGENT_INTERNAL_SECRET and exposes GET /health", async () => {
    const app = buildTestApp({ secret: TEST_HS256_SECRET });

    const unauth = await app.handle(
      new Request("http://localhost/v1/internal/index", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          operation: "upsert",
          userId: "u1",
          entityType: "note",
          entityId: "n1",
          title: "Plan",
          content: "Ship phase 1",
        }),
      })
    );
    expect(unauth.status).toBe(401);

    const okRes = await app.handle(
      new Request("http://localhost/v1/internal/index", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-agent-internal-secret": TEST_INTERNAL_SECRET,
        },
        body: JSON.stringify({
          operation: "upsert",
          userId: "u1",
          entityType: "note",
          entityId: "n1",
          title: "Plan",
          content: "Ship phase 1",
        }),
      })
    );
    expect(okRes.status).toBe(200);
    const indexed = (await okRes.json()) as {
      ok: boolean;
      result: { status: string };
    };
    expect(indexed.ok).toBe(true);
    expect(indexed.result.status).toBe("indexed");

    const healthRes = await app.handle(new Request("http://localhost/health"));
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      status: string;
      turso: { ok: boolean };
      embeddings: { model: string; dimensions: number };
    };
    expect(health.status).toBe("healthy");
    expect(health.turso.ok).toBe(true);
    expect(health.embeddings.model).toBe("bge-small-en-v1.5");
    expect(health.embeddings.dimensions).toBe(384);

    const notFoundRes = await app.handle(
      new Request("http://localhost/favicon.ico")
    );
    expect(notFoundRes.status).toBe(404);
    const notFoundBody = (await notFoundRes.json()) as {
      ok: boolean;
      error: { code: string };
    };
    expect(notFoundBody.ok).toBe(false);
    expect(notFoundBody.error.code).toBe("NOT_FOUND");
  });
});
