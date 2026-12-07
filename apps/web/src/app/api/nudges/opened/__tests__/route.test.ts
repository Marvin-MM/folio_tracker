import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { ulid } from "ulidx";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createDbConnection, type DbConnection } from "@repo/db/client";
import { MIGRATIONS_DIR } from "@repo/db/migrations";
import {
  systemNudgeLogs,
  userNudgePreferences,
  users,
} from "@repo/db/schema";
import { UnauthorizedError } from "@repo/core/dal/errors";
import { DrizzleNudgeRepository } from "@repo/core/dal/nudge-repository";
import { InMemoryActivityTracker } from "@repo/core/providers/activity-tracker";
import { SystemNudgeService } from "@repo/core/services/system-nudge-service";

const { requireSessionMock, serviceHolder } = vi.hoisted(() => ({
  requireSessionMock: vi.fn(),
  serviceHolder: {
    current: null as SystemNudgeService | null,
  },
}));

vi.mock("@/server/dal/auth-guard", () => ({
  requireSession: requireSessionMock,
}));

vi.mock("@repo/core/services/system-nudge-service", async () => {
  const actual = await vi.importActual<
    typeof import("@repo/core/services/system-nudge-service")
  >("@repo/core/services/system-nudge-service");
  return {
    ...actual,
    systemNudgeService: {
      recordNudgeOpened: (userId: string, nudgeId: string) =>
        serviceHolder.current!.recordNudgeOpened(userId, nudgeId),
    },
  };
});

import { POST } from "../route";

describe("POST /api/nudges/opened security & click attribution", () => {
  let tempDir: string;
  let conn: DbConnection;
  let userAId: string;
  let userBId: string;
  let nudgeAId: string;

  beforeAll(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), "folio-nudge-opened-"));
    conn = createDbConnection({
      url: `file:${path.join(tempDir, "test.db")}`,
    });
    await migrate(conn.db, { migrationsFolder: MIGRATIONS_DIR });
    const repo = new DrizzleNudgeRepository(conn.db);
    serviceHolder.current = new SystemNudgeService({
      repo,
      activityTracker: new InMemoryActivityTracker(),
    });
  });

  afterAll(() => {
    conn.client.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    requireSessionMock.mockReset();
    await conn.db.delete(systemNudgeLogs);
    await conn.db.delete(userNudgePreferences);
    await conn.db.delete(users);

    userAId = ulid();
    userBId = ulid();
    nudgeAId = ulid();

    await conn.db.insert(users).values([
      { id: userAId, name: "Alice", email: "alice@example.com", role: "user" },
      { id: userBId, name: "Bob", email: "bob@example.com", role: "user" },
    ]);
    await conn.db.insert(userNudgePreferences).values({
      userId: userAId,
      enabled: true,
      ignoredStreak: 4,
      nextEligibleAt: Date.now() + 86_400_000,
      autoPausedAt: null,
      updatedAt: Date.now(),
    });
    await conn.db.insert(systemNudgeLogs).values({
      id: nudgeAId,
      userId: userAId,
      localDateKey: "2026-12-07",
      category: "habit_streak_save",
      templateKey: "habit_streak_save_bal_1",
      deepLink: "/app/habits",
      deliveryStatus: "delivered",
      sentAt: Date.now() - 60_000,
      clickedAt: null,
    });
  });

  function makeReq(body: unknown) {
    return new NextRequest("http://localhost:3000/api/nudges/opened", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it("rejects User B attempting to attribute User A's nudgeId with 404 and updates 0 rows", async () => {
    requireSessionMock.mockResolvedValue({ user: { id: userBId } });
    const res = await POST(makeReq({ nudgeId: nudgeAId }));
    expect(res.status).toBe(404);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");

    const [log] = await conn.db
      .select()
      .from(systemNudgeLogs)
      .where(eq(systemNudgeLogs.id, nudgeAId));
    expect(log?.clickedAt).toBeNull();

    const [prefs] = await conn.db
      .select()
      .from(userNudgePreferences)
      .where(eq(userNudgePreferences.userId, userAId));
    expect(prefs?.ignoredStreak).toBe(4);
  });

  it("stamps clickedAt and resets fatigue backoff for owner User A (and stays idempotent on repeat)", async () => {
    requireSessionMock.mockResolvedValue({ user: { id: userAId } });
    const first = await POST(makeReq({ nudgeId: nudgeAId }));
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true, attributed: true });

    const [log] = await conn.db
      .select()
      .from(systemNudgeLogs)
      .where(eq(systemNudgeLogs.id, nudgeAId));
    expect(log?.clickedAt).not.toBeNull();

    const [prefs] = await conn.db
      .select()
      .from(userNudgePreferences)
      .where(eq(userNudgePreferences.userId, userAId));
    expect(prefs?.ignoredStreak).toBe(0);
    expect(prefs?.nextEligibleAt).toBeNull();
    expect(prefs?.autoPausedAt).toBeNull();

    // Repeat call (e.g. Safari fallback after SW fetch) is cleanly idempotent
    const second = await POST(makeReq({ nudgeId: nudgeAId }));
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ ok: true, attributed: false });
  });

  it("returns 400 for malformed ULIDs and 401 when unauthenticated", async () => {
    requireSessionMock.mockResolvedValueOnce({ user: { id: userAId } });
    const invalid = await POST(makeReq({ nudgeId: "not-a-ulid" }));
    expect(invalid.status).toBe(400);

    requireSessionMock.mockRejectedValueOnce(new UnauthorizedError());
    const unauth = await POST(makeReq({ nudgeId: nudgeAId }));
    expect(unauth.status).toBe(401);
  });
});
