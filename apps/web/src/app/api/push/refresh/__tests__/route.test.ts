import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { migrate } from "drizzle-orm/libsql/migrator";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDbConnection, type DbConnection } from "@repo/db/client";
import { MIGRATIONS_DIR } from "@repo/db/migrations";
import { pushSubscriptions, userNudgePreferences, users } from "@repo/db/schema";
import { UnauthorizedError } from "@repo/core/dal/errors";
import { DrizzleNotificationRepository } from "@repo/core/dal/notification-repository";

const { requireSession, holder } = vi.hoisted(() => ({
  requireSession: vi.fn(),
  holder: { repo: null as unknown as Record<string, (...args: unknown[]) => unknown> },
}));
vi.mock("@/server/dal/auth-guard", () => ({ requireSession }));
vi.mock("@repo/core/dal/notification-repository", async (original) => ({
  ...(await original<typeof import("@repo/core/dal/notification-repository")>()),
  notificationRepository: new Proxy({}, { get: (_target, key: string) => (...args: unknown[]) => holder.repo[key]!(...args) }),
}));

import { syncPushSubscriptionAction } from "@/actions/notifications";
import { POST } from "../route";

const endpoint = (id: string) => `https://fcm.googleapis.com/fcm/send/${id}`;
const post = (body: unknown) => POST(new NextRequest("http://localhost/api/push/refresh", { method: "POST", body: JSON.stringify(body) }));

describe("keeping a device enrolled after its push subscription is replaced", () => {
  let dir: string;
  let conn: DbConnection;
  let mira: string;
  let teo: string;
  const rows = async () => (await conn.db.select().from(pushSubscriptions)).map(({ userId, endpoint: value, p256dh, userAgent }) => ({ userId, endpoint: value, p256dh, userAgent }));

  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "folio-push-"));
    conn = createDbConnection({ url: `file:${path.join(dir, "test.db")}` });
    await migrate(conn.db, { migrationsFolder: MIGRATIONS_DIR });
    await conn.enableForeignKeys();
    holder.repo = new DrizzleNotificationRepository(conn.db) as unknown as typeof holder.repo;
  });
  afterAll(() => { conn.client.close(); rmSync(dir, { recursive: true, force: true }); });
  beforeEach(async () => {
    for (const table of [pushSubscriptions, userNudgePreferences, users]) await conn.db.delete(table);
    const people = await conn.db.insert(users).values(["mira", "teo"].map((name) => ({ name, email: `${name}@folio.test`, emailVerified: true, timezone: "UTC" }))).returning();
    [mira, teo] = people.map((person) => person.id) as [string, string];
    await conn.db.insert(pushSubscriptions).values({ userId: mira, endpoint: endpoint("old"), p256dh: "k1", auth: "a1", userAgent: "Firefox", createdAt: 1 });
    requireSession.mockReset().mockResolvedValue({ user: { id: mira } });
  });

  it("swaps the endpoint in place for its owner", async () => {
    const response = await post({ oldEndpoint: endpoint("old"), endpoint: endpoint("new"), p256dh: "k2", auth: "a2" });
    expect(response.status).toBe(200);
    expect(await rows()).toEqual([{ userId: mira, endpoint: endpoint("new"), p256dh: "k2", userAgent: "Firefox" }]);
  });

  it("changes nothing for other people, unknown endpoints, untrusted hosts or signed-out requests", async () => {
    const before = await rows();
    const body = { oldEndpoint: endpoint("old"), endpoint: endpoint("new"), p256dh: "k2", auth: "a2" };
    requireSession.mockResolvedValueOnce({ user: { id: teo } });
    expect((await post(body)).status).toBe(404);
    expect((await post({ ...body, oldEndpoint: endpoint("unknown") })).status).toBe(404);
    expect((await post({ ...body, endpoint: "https://attacker.example/push" })).status).toBe(400);
    expect((await post(null)).status).toBe(400);
    requireSession.mockRejectedValueOnce(new UnauthorizedError());
    expect((await post(body)).status).toBe(401);
    expect(await rows()).toEqual(before);
  });

  it("re-saves an enrolled browser when the app opens, but never enrols one by itself", async () => {
    const next = { endpoint: endpoint("new"), p256dh: "k2", auth: "a2", userAgent: "Firefox" };
    expect(await syncPushSubscriptionAction({ ...next, endpoint: endpoint("old"), previousEndpoint: null })).toMatchObject({ data: { status: "current" } });
    expect(await syncPushSubscriptionAction({ ...next, previousEndpoint: null })).toMatchObject({ data: { status: "not_enrolled" } });
    expect(await rows()).toHaveLength(1);
    // The push service already rejected the old endpoint, so its row was pruned before the app opened.
    await conn.db.delete(pushSubscriptions);
    expect(await syncPushSubscriptionAction({ ...next, previousEndpoint: endpoint("old") })).toMatchObject({ data: { status: "refreshed" } });
    expect(await rows()).toMatchObject([{ userId: mira, endpoint: endpoint("new") }]);
  });
});
