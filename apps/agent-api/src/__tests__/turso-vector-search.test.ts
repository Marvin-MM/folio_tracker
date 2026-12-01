import { migrate } from "drizzle-orm/libsql/migrator";
import { SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AGENT_JWT_AUDIENCE, AGENT_JWT_ISSUER } from "@repo/contracts";
import { createDbConnection, type DbConnection } from "@repo/db";
import { MIGRATIONS_DIR } from "@repo/db/migrations";
import { users } from "@repo/db/schema";
import { createAgentApp } from "../adapters/inbound/http-elysia/app";
import { JoseJwtVerifier } from "../adapters/outbound/auth/jose-jwt-verifier";
import { NodeSha256Hasher } from "../adapters/outbound/crypto/node-sha256-hasher";
import { DeterministicTestEmbeddingAdapter } from "../adapters/outbound/embeddings/deterministic-test-embedding-adapter";
import { TursoVectorSearchAdapter } from "../adapters/outbound/persistence/turso-vector-search-adapter";
import { HealthService } from "../application/services/health-service";
import { IndexEntityService } from "../application/services/index-entity-service";
import { SearchVectorsService } from "../application/services/search-vectors-service";

const SECRET = "vector-search-test-secret-key-32-chars-minimum";

describe("TursoVectorSearchAdapter — User-Scoped F32_BLOB(384) Exact Cosine Scan", () => {
  let conn: DbConnection;
  let vectorStore: TursoVectorSearchAdapter;
  let indexService: IndexEntityService;
  let searchService: SearchVectorsService;

  beforeAll(async () => {
    conn = createDbConnection({ url: ":memory:" });
    await conn.enableForeignKeys();
    await migrate(conn.db, { migrationsFolder: MIGRATIONS_DIR });

    await conn.db.insert(users).values([
      {
        id: "user-a",
        name: "Alice",
        email: "alice@folio.test",
        emailVerified: true,
        timezone: "UTC",
      },
      {
        id: "user-b",
        name: "Bob",
        email: "bob@folio.test",
        emailVerified: true,
        timezone: "UTC",
      },
    ]);

    const embeddings = new DeterministicTestEmbeddingAdapter();
    const hasher = new NodeSha256Hasher();
    vectorStore = new TursoVectorSearchAdapter(conn.client);
    indexService = new IndexEntityService({
      embeddings,
      vectorStore,
      hasher,
    });
    searchService = new SearchVectorsService({
      embeddings,
      vectorStore,
    });
  });

  afterAll(() => {
    conn.client.close();
  });

  it("enforces zero cross-tenant bleed even when another user has an identical embedding vector", async () => {
    const sharedText =
      "Quarterly tax audit preparation checklist and Uganda electricity bill payment schedule";

    const first = await indexService.execute({
      operation: "upsert",
      userId: "user-a",
      entityType: "note",
      entityId: "note-a-tax",
      title: "Tax Checklist",
      content: sharedText,
    });
    expect(first.status).toBe("indexed");

    // Re-indexing identical content skips redundant embedding work
    const repeat = await indexService.execute({
      operation: "upsert",
      userId: "user-a",
      entityType: "note",
      entityId: "note-a-tax",
      title: "Tax Checklist",
      content: sharedText,
    });
    expect(repeat.status).toBe("unchanged");

    await indexService.execute({
      operation: "upsert",
      userId: "user-a",
      entityType: "task",
      entityId: "task-a-garden",
      title: "Water balcony herbs",
      content: "Basil and rosemary need morning sun and light watering",
    });

    // User B stores the EXACT SAME text as User A — must NEVER leak to User A
    await indexService.execute({
      operation: "upsert",
      userId: "user-b",
      entityType: "note",
      entityId: "note-b-secret-tax",
      title: "Tax Checklist",
      content: sharedText,
    });

    await indexService.execute({
      operation: "upsert",
      userId: "user-b",
      entityType: "operation",
      entityId: "op-b-deploy",
      title: "Production Kubernetes Rollout",
      content: "Canary deployment steps for cluster release",
    });

    // Search as User A
    const userAHits = await searchService.execute("user-a", {
      query: "tax audit checklist electricity bill",
      limit: 10,
    });

    expect(userAHits.length).toBe(2);
    expect(userAHits[0]?.entityId).toBe("note-a-tax");
    expect(userAHits[0]?.similarity).toBeGreaterThan(userAHits[1]!.similarity);
    expect(
      userAHits.some(
        (hit) =>
          hit.entityId === "note-b-secret-tax" || hit.entityId === "op-b-deploy"
      )
    ).toBe(false);

    // Search as User B with entityTypes filter
    const userBOps = await searchService.execute("user-b", {
      query: "Kubernetes deployment canary",
      entityTypes: ["operation"],
      limit: 10,
    });
    expect(userBOps.map((hit) => hit.entityId)).toEqual(["op-b-deploy"]);
  });

  it("bounds snippets to <= 400 chars, blocks cross-tenant overwrite, and supports HTTP search + delete", async () => {
    const longContent = "Deployment runbook step. ".repeat(40);
    await indexService.execute({
      operation: "upsert",
      userId: "user-a",
      entityType: "operation",
      entityId: "op-a-long",
      title: "Long Runbook",
      content: longContent,
    });

    // Cross-tenant overwrite attempt on User A's entityId must NOT modify User A's row
    await indexService.execute({
      operation: "upsert",
      userId: "user-b",
      entityType: "operation",
      entityId: "op-a-long",
      title: "Hijacked Title",
      content: "Malicious overwrite content",
    });

    const app = createAgentApp({
      tokenVerifier: new JoseJwtVerifier({ secret: SECRET }),
      indexEntity: indexService,
      searchVectors: searchService,
      healthCheck: new HealthService({
        vectorStore,
        embeddings: new DeterministicTestEmbeddingAdapter(),
      }),
    });

    const nowSec = Math.floor(Date.now() / 1000);
    const tokenA = await new SignJWT({ role: "user", timezone: "UTC" })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setSubject("user-a")
      .setIssuer(AGENT_JWT_ISSUER)
      .setAudience(AGENT_JWT_AUDIENCE)
      .setJti("01JVECTORSEARCH00000000001")
      .setIssuedAt(nowSec)
      .setExpirationTime(nowSec + 60)
      .sign(new TextEncoder().encode(SECRET));

    const searchRes = await app.handle(
      new Request("http://localhost/v1/search/vectors", {
        method: "POST",
        headers: {
          authorization: `Bearer ${tokenA}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          query: "Long Runbook Deployment",
          entityTypes: ["operation"],
          limit: 5,
        }),
      })
    );

    expect(searchRes.status).toBe(200);
    const searchJson = (await searchRes.json()) as {
      ok: boolean;
      hits: Array<{ entityId: string; snippet: string }>;
    };
    expect(searchJson.ok).toBe(true);
    expect(searchJson.hits).toHaveLength(1);
    expect(searchJson.hits[0]?.entityId).toBe("op-a-long");
    expect(searchJson.hits[0]?.snippet.length).toBeLessThanOrEqual(400);
    expect(searchJson.hits[0]?.snippet).toContain("Long Runbook");
    expect(searchJson.hits[0]?.snippet).not.toContain("Hijacked");

    // Delete removes the document cleanly
    const del = await indexService.execute({
      operation: "delete",
      userId: "user-a",
      entityType: "operation",
      entityId: "op-a-long",
    });
    expect(del.status).toBe("deleted");

    const afterDelete = await searchService.execute("user-a", {
      query: "Long Runbook",
      entityTypes: ["operation"],
      limit: 5,
    });
    expect(afterDelete).toHaveLength(0);
  });
});
