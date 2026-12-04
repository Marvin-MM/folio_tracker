import { and, eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { SignJWT } from "jose";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AGENT_JWT_AUDIENCE, AGENT_JWT_ISSUER } from "@repo/contracts";
import { createDbConnection, type DbConnection } from "@repo/db";
import { MIGRATIONS_DIR } from "@repo/db/migrations";
import { notes, operationMembers, operations, operationVersions, projectMembers, projects, users } from "@repo/db/schema";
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
    vectorStore = new TursoVectorSearchAdapter(conn.client, false);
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

  it("excludes project snippets after the indexed user's membership is revoked", async () => {
    const projectId = "shared-vector-project";
    const noteId = "shared-vector-note";
    const content = "Workshop equipment inventory";
    await conn.db.insert(projects).values({ id: projectId, name: "Workshop", ownerId: "user-b" });
    await conn.db.insert(projectMembers).values({ projectId, userId: "user-a", role: "viewer" });
    await conn.db.insert(notes).values({ id: noteId, userId: "user-b", projectId, title: "Inventory", content });
    await indexService.execute({ operation: "upsert", userId: "user-a", entityType: "note", entityId: noteId, title: "Inventory", content });

    const authorizedSearch = new SearchVectorsService({
      embeddings: new DeterministicTestEmbeddingAdapter(),
      vectorStore: new TursoVectorSearchAdapter(conn.client),
    });
    const query = { query: content, entityTypes: ["note" as const], limit: 5 };
    expect(await authorizedSearch.execute("user-a", query)).toEqual(
      expect.arrayContaining([expect.objectContaining({ entityId: noteId })]),
    );
    await conn.db.delete(projectMembers).where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, "user-a")));
    expect(await authorizedSearch.execute("user-a", query)).toEqual([]);
  });

  it("shows current shared content after edits and lets an authorized editor refresh the owner index", async () => {
    const projectId = "vector-refresh-project";
    const entityId = "vector-refresh-note";
    await conn.db.insert(projects).values({ id: projectId, name: "Workshop", ownerId: "user-a" });
    await conn.db.insert(projectMembers).values([
      { projectId, userId: "user-a", role: "owner" },
      { projectId, userId: "user-b", role: "editor" },
    ]);
    await conn.db.insert(notes).values({
      id: entityId, userId: "user-a", projectId, title: "Live inventory", content: "Original checklist", updatedAt: 1,
    });
    const store = new TursoVectorSearchAdapter(conn.client);
    const embeddings = new DeterministicTestEmbeddingAdapter();
    const index = new IndexEntityService({ embeddings, vectorStore: store, hasher: new NodeSha256Hasher() });
    const search = new SearchVectorsService({ embeddings, vectorStore: store });
    const refresh = (userId: string) => index.execute({
      operation: "upsert", userId, entityType: "note", entityId,
      title: "", content: "",
    });
    await refresh("user-a");
    await conn.db.update(notes).set({ content: "Updated equipment checklist", updatedAt: 2 }).where(eq(notes.id, entityId));
    const query = { entityTypes: ["note" as const], query: "Updated equipment checklist", limit: 50 };
    const matching = async (userId: string) => (await search.execute(userId, query)).find((hit) => hit.entityId === entityId);
    expect(await matching("user-b")).toMatchObject({ distance: 1, snippet: "Live inventory — Updated equipment checklist" });
    await refresh("user-b");
    expect((await store.getExistingMeta("user-a", "note", entityId))?.updatedAt).toBe(2);
    expect(await matching("user-a")).toMatchObject({ snippet: "Live inventory — Updated equipment checklist" });
    const currentDistance = (await matching("user-a"))!.distance;
    await conn.db.update(notes).set({ isPinned: true, updatedAt: 3 }).where(eq(notes.id, entityId));
    expect((await matching("user-b"))?.distance).toBe(currentDistance);
    await expect(refresh("user-b")).resolves.toMatchObject({ status: "unchanged" });
    expect((await store.getExistingMeta("user-a", "note", entityId))?.updatedAt).toBe(3);
    expect(await store.deleteDocument("user-b", "note", entityId)).toBe(false);
    await conn.db.delete(projectMembers).where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, "user-b")));
    expect(await matching("user-b")).toBeUndefined();
    await conn.db.delete(notes).where(eq(notes.id, entityId));
    expect(await store.deleteDocument("user-b", "note", entityId)).toBe(true);
    expect(await store.getExistingMeta("user-a", "note", entityId)).toBeNull();
  });

  it("indexes the canonical current Operation steps when a collaborator refreshes its index", async () => {
    const entityId = "operation-step-vector";
    await conn.db.insert(operations).values({ id: entityId, ownerId: "user-a", slug: entityId,
      title: "Equipment preparation", summary: "Start of day", updatedAt: 10 });
    await conn.db.insert(operationMembers).values({ operationId: entityId, userId: "user-b", role: "collaborator" });
    await conn.db.insert(operationVersions).values({ operationId: entityId, versionNumber: 1, createdById: "user-b",
      stepsSnapshotJson: JSON.stringify([{ title: "Calibrate the torque wrench", bodyMarkdown: "Check the click at 40 Newton meters" }]) });
    const store = new TursoVectorSearchAdapter(conn.client);
    const embeddings = new DeterministicTestEmbeddingAdapter();
    const index = new IndexEntityService({ embeddings, vectorStore: store, hasher: new NodeSha256Hasher() });
    const source = await store.resolveIndexSource("user-b", "operation", entityId);
    expect(source).toMatchObject({ ownerId: "user-a", content: expect.stringContaining("Check the click at 40 Newton meters") });
    expect(await store.listOperationIndexRepairs("user-a", embeddings.modelName)).toContain(entityId);
    await index.execute({ operation: "upsert", userId: "user-b", entityType: "operation", entityId,
      title: "Ignored", content: "Ignored" });
    expect(await store.listOperationIndexRepairs("user-a", embeddings.modelName)).not.toContain(entityId);
    const search = new SearchVectorsService({ embeddings, vectorStore: store });
    expect(await search.execute("user-a", { query: `${source!.title}\n\n${source!.content}`, limit: 5 }))
      .toContainEqual(expect.objectContaining({ entityId, distance: expect.closeTo(0, 4) }));
    expect(await search.execute("user-b", { query: "torque wrench", limit: 5 })).toEqual([]);
    await conn.db.delete(operations).where(eq(operations.id, entityId));
    expect(await store.deleteDocument("user-a", "operation", entityId)).toBe(true);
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
