import { MIGRATIONS_DIR } from "@repo/db/migrations";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { generateVAPIDKeys } from "web-push";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DrizzleNotificationRepository } from "@repo/core/dal/notification-repository";
import { createDbConnection, type DbConnection } from "@repo/db/client";
import { users } from "@repo/db/schema";
import {
  WebPushNotificationChannel,
  WebPushTransport,
  type PushTransport,
} from "@repo/core/providers/channels/web-push-notification-channel";

describe("WebPushNotificationChannel — 404/410 automatic subscription pruning", () => {
  let tempDir: string;
  let conn: DbConnection;
  let userId: string;

  beforeAll(async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), "folio-push-test-"));
    conn = createDbConnection({ url: `file:${path.join(tempDir, "test.db")}` });
    await migrate(conn.db, {
      migrationsFolder: MIGRATIONS_DIR,
    });
    await conn.enableForeignKeys();

    const [createdUser] = await conn.db
      .insert(users)
      .values({
        name: "Push Tester",
        email: "push@folio.test",
        emailVerified: true,
      })
      .returning();
    userId = createdUser!.id;
  });

  afterAll(() => {
    conn.client.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("configures the installed web-push adapter with a real VAPID keypair", () => {
    const keys = generateVAPIDKeys();
    vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", keys.publicKey);
    vi.stubEnv("VAPID_PRIVATE_KEY", keys.privateKey);
    try {
      expect(new WebPushTransport().configuration()).toBe("ready");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(["malformed", "mismatched", "subject"])("skips %s VAPID configuration and logs a redacted error only once", async (problem) => {
    const keys = generateVAPIDKeys();
    vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", keys.publicKey);
    vi.stubEnv("VAPID_PRIVATE_KEY", problem === "malformed" ? "broken" : problem === "mismatched" ? generateVAPIDKeys().privateKey : keys.privateKey);
    vi.stubEnv("VAPID_SUBJECT", problem === "subject" ? "private-subject" : "mailto:test@example.test");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const repo = new DrizzleNotificationRepository(conn.db);
      const subscriptions = vi.spyOn(repo, "listPushSubscriptionsForUser");
      const transport = new WebPushTransport();
      expect(transport.configuration()).toBe("invalid");
      const channel = new WebPushNotificationChannel(repo, transport);
      expect(await channel.send({ userId, type: "test", title: "Test", body: "Body", entityType: "test", entityId: "test", deepLink: "/app" }))
        .toMatchObject({ delivered: false, skipped: true, detail: "VAPID configuration is invalid." });
      expect(subscriptions).not.toHaveBeenCalled();
      expect(log.mock.calls).toEqual([["Invalid Web Push VAPID configuration."]]);
    } finally {
      log.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it("sends to all subscriptions via Promise.allSettled and immediately deletes 410 Gone and 404 endpoints", async () => {
    const repo = new DrizzleNotificationRepository(conn.db);

    const healthyEndpoint = "https://push.example.test/healthy";
    const goneEndpoint = "https://push.example.test/expired-410";
    const missingEndpoint = "https://push.example.test/missing-404";
    const transientFailEndpoint = "https://push.example.test/server-500";

    const deviceIds = new Map<string, string>();
    for (const endpoint of [
      healthyEndpoint,
      goneEndpoint,
      missingEndpoint,
      transientFailEndpoint,
    ]) {
      const device = await repo.upsertPushSubscription({
        userId,
        endpoint,
        p256dh: "p256dh-test-key",
        auth: "auth-test-key",
        userAgent: "Vitest",
      });
      deviceIds.set(endpoint, device.id);
    }

    const mockTransport: PushTransport = {
      configuration: () => "ready",
      async send(subscription) {
        if (subscription.endpoint === goneEndpoint) {
          throw Object.assign(new Error("Subscription expired"), {
            statusCode: 410,
          });
        }
        if (subscription.endpoint === missingEndpoint) {
          throw Object.assign(new Error("Endpoint not found"), {
            statusCode: 404,
          });
        }
        if (subscription.endpoint === transientFailEndpoint) {
          throw Object.assign(new Error("Upstream 500"), { statusCode: 500 });
        }
      },
    };

    const channel = new WebPushNotificationChannel(repo, mockTransport);
    const result = await channel.send({
      userId,
      type: "reminder.due",
      title: "Pay Umeme bill",
      body: "Due at 09:00",
      entityType: "task",
      entityId: "task-1",
      reminderId: "rem-1",
      deepLink: "/app/inbox?item=task-1",
    });

    expect(result.delivered).toBe(true);
    expect(result.removedDeviceIds).toEqual(
      expect.arrayContaining([
        deviceIds.get(goneEndpoint),
        deviceIds.get(missingEndpoint),
      ])
    );
    expect(result.removedDeviceIds).toHaveLength(2);

    // Remaining rows in SQLite must contain healthy + transient 500 only (410 & 404 deleted)
    const remaining = await repo.listPushSubscriptionsForUser(userId);
    const remainingEndpoints = remaining.map((r) => r.endpoint);
    expect(remainingEndpoints).toContain(healthyEndpoint);
    expect(remainingEndpoints).toContain(transientFailEndpoint);
    expect(remainingEndpoints).not.toContain(goneEndpoint);
    expect(remainingEndpoints).not.toContain(missingEndpoint);
  });

  it("keeps a re-enrolled device when an expired response arrives for its old keys", async () => {
    const repo = new DrizzleNotificationRepository(conn.db);
    const input = {
      userId,
      endpoint: "https://push.example.test/rotated",
      p256dh: "old",
      auth: "old",
    };
    const old = await repo.upsertPushSubscription(input);
    const current = await repo.upsertPushSubscription({
      ...input,
      p256dh: "new",
      auth: "new",
    });
    expect(await repo.pruneExpiredDevice(old)).toBe(false);
    expect(await repo.listPushSubscriptionsForUser(userId)).toContainEqual(current);
  });
});
