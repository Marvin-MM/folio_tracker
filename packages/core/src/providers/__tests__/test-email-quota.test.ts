import { MIGRATIONS_DIR } from "@repo/db/migrations";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/libsql/migrator";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DrizzleNotificationRepository } from "@repo/core/dal/notification-repository";
import { DrizzleUserRepository } from "@repo/core/dal/user-repository";
import { createDbConnection, type DbConnection } from "@repo/db/client";
import { testEmailReservations, users } from "@repo/db/schema";
import { EmailNotificationChannel } from "../channels/email-notification-channel";
import { NotificationService } from "@repo/core/services/notification-service";
import type { NotificationPayload } from "../notification-channel";

let directory: string;
let first: DbConnection;
let second: DbConnection;
let repo: DrizzleNotificationRepository;
const payload: NotificationPayload = {
  userId: "alice", type: "reminder.test", entityType: "test", entityId: "test",
  title: "Reminder", body: "Test", deepLink: "/app/settings/notifications",
};

beforeEach(async () => {
  directory = mkdtempSync(path.join(tmpdir(), "folio-test-email-"));
  const url = "file:" + path.join(directory, "quota.db");
  first = createDbConnection({ url });
  second = createDbConnection({ url });
  await migrate(first.db, { migrationsFolder: MIGRATIONS_DIR });
  await second.pragmasReady;
  await first.db.insert(users).values(["alice", "bob"].map(id => ({
    id, name: id, email: `${id}@example.test`, emailVerified: true,
  })));
  repo = new DrizzleNotificationRepository(first.db);
});

afterEach(() => {
  first.client.close();
  second.client.close();
  rmSync(directory, { recursive: true, force: true });
});

it("reserves at most two attempts across concurrent clients and frees only expired slots", async () => {
  const otherRepo = new DrizzleNotificationRepository(second.db);
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) =>
    (i % 2 === 0 ? repo : otherRepo).reserveTestEmail("alice", String(i))
  ));
  expect(results.filter(Boolean)).toHaveLength(2);
  const [old, recent] = await first.db.select().from(testEmailReservations);
  if (!old || !recent) throw new Error("Expected two saved reservations.");
  expect(await otherRepo.reserveTestEmail("alice", recent.requestId)).toBe(true);
  expect(await repo.reserveTestEmail("bob", recent.requestId)).toBe(true);
  await first.db.update(testEmailReservations).set({ reservedAt: Date.now() - 86_400_001 })
    .where(eq(testEmailReservations.requestId, old.requestId));
  expect(await otherRepo.reserveTestEmail("alice", "new")).toBe(true);
  expect(await repo.reserveTestEmail("alice", "next")).toBe(false);
  await first.db.delete(users).where(eq(users.id, "alice"));
  expect((await first.db.select().from(testEmailReservations)).map(row => row.userId)).toEqual(["bob"]);
});

it("skips ineligible tests before reserving, retains uncertain attempts, and leaves real reminders eligible", async () => {
  const transport = { isConfigured: vi.fn(() => false), send: vi.fn().mockResolvedValue(undefined) };
  const channel = new EmailNotificationChannel(new DrizzleUserRepository(first.db), repo, transport);
  expect(await channel.send(payload)).toMatchObject({ skipped: true });
  transport.isConfigured.mockReturnValue(true);
  await first.db.update(users).set({ emailRemindersEnabled: false }).where(eq(users.id, "alice"));
  expect(await channel.send({ ...payload, pushDelivered: true })).toMatchObject({ skipped: true });
  expect(await first.db.select().from(testEmailReservations)).toHaveLength(0);

  transport.send.mockRejectedValueOnce(new Error("ambiguous provider timeout"));
  await expect(channel.send({ ...payload, deliveryKey: "durable-event" })).rejects.toThrow("timeout");
  expect(await channel.send({ ...payload, deliveryKey: "durable-event" })).toMatchObject({ delivered: true });
  expect(transport.send.mock.calls.slice(0, 2).map(([request]) => request.deliveryKey))
    .toEqual(["durable-event", "durable-event"]);
  expect(await channel.send(payload)).toMatchObject({ delivered: true });
  expect(await channel.send(payload)).toMatchObject({ skipped: true, detail: expect.stringContaining("limit") });
  expect(await channel.send({ ...payload, type: "reminder.triggered" })).toMatchObject({ delivered: true });
  expect(transport.send).toHaveBeenCalledTimes(4);
});

it("starts opted-in email while push is pending and waits for the actual push outcome for fallback", async () => {
  const transport = { send: vi.fn().mockResolvedValue(undefined) };
  const email = new EmailNotificationChannel(new DrizzleUserRepository(first.db), repo, transport);
  const push = Promise.withResolvers<boolean>();
  const service = new NotificationService({ repo, channels: [
    { name: "web_push", send: async () => ({ channel: "web_push", delivered: await push.promise }) },
    email,
  ] });
  const optedIn = service.sendTestReminder("alice", "UTC");
  try {
    await vi.waitFor(() => expect(transport.send).toHaveBeenCalledOnce());
  } finally {
    push.resolve(true);
    await optedIn;
  }
  await first.db.update(users).set({ emailRemindersEnabled: false }).where(eq(users.id, "alice"));
  expect(await service.sendTestReminder("alice", "UTC")).toContainEqual(expect.objectContaining({
    channel: "email", skipped: true,
  }));
  expect(await email.send(payload, Promise.resolve(false))).toMatchObject({ delivered: true });
  expect(transport.send).toHaveBeenCalledTimes(2);
});
