import { createClient } from "@libsql/client";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createDbConnection, type DbConnection } from "../client";

let directory: string;
let connection: DbConnection;
beforeEach(() => {
  directory = mkdtempSync(path.join(tmpdir(), "folio-local-connection-"));
  vi.stubEnv("TURSO_SYNC_URL", "file:" + path.join(directory, "other.db"));
  vi.stubEnv("TURSO_AUTH_TOKEN", "unused-test-token");
  connection = createDbConnection({ url: "file:" + path.join(directory, "explicit.db") });
});
afterEach(() => {
  connection.client.close();
  vi.unstubAllEnvs();
  rmSync(directory, { force: true, recursive: true });
});

it("uses the explicit file and configures WAL and both local handles before first use", async () => {
  expect(connection.pragmasReady).toBe(connection.pragmasReady);
  const client = connection.client;
  const files = await client.execute("PRAGMA database_list");
  expect(files.rows[0]?.file).toBe(path.join(directory, "explicit.db"));
  expect((await client.execute("PRAGMA journal_mode")).rows[0]?.journal_mode).toBe("wal");
  expect((await client.execute("PRAGMA synchronous")).rows[0]?.synchronous).toBe(1);
  expect((await client.execute("PRAGMA foreign_keys")).rows[0]?.foreign_keys).toBe(1);
  const tx = await client.transaction();
  try {
    expect((await tx.execute("PRAGMA synchronous")).rows[0]?.synchronous).toBe(1);
    expect((await tx.execute("PRAGMA foreign_keys")).rows[0]?.foreign_keys).toBe(1);
  } finally {
    await tx.rollback();
  }
  vi.stubEnv("FOLIO_SQLITE_SYNCHRONOUS", "FULL");
  client.reconnect();
  expect((await client.execute("PRAGMA synchronous")).rows[0]?.synchronous).toBe(2);
});

it("defers initialization failures to callers and recovers when configuration is fixed", async () => {
  vi.stubEnv("FOLIO_SQLITE_SYNCHRONOUS", "wrong");
  await expect(connection.client.execute("SELECT 1")).rejects.toThrow(/must be NORMAL or FULL/);
  vi.stubEnv("FOLIO_SQLITE_SYNCHRONOUS", "NORMAL");
  await expect(connection.client.execute("SELECT 1")).resolves.toBeDefined();
});

it("allows WAL reads and retries a plain insert and an atomic batch while the writer is open", async () => {
  const { client } = connection;
  await client.execute("CREATE TABLE probe (id INTEGER PRIMARY KEY)");
  const writer = await client.transaction();
  await writer.execute("INSERT INTO probe VALUES (1)");
  expect((await client.execute("SELECT id FROM probe")).rows).toEqual([]);
  // The same event loop has to run the commit while the other operations wait.
  const commit = new Promise<void>((resolve, reject) => {
    setTimeout(() => writer.commit().then(resolve, reject), 25);
  });
  await Promise.all([commit, client.execute("INSERT INTO probe VALUES (2)"),
    client.batch(["INSERT INTO probe VALUES (3)", "INSERT INTO probe VALUES (4)"])]);
  expect((await client.execute("SELECT id FROM probe ORDER BY id")).rows.map((r) => r.id)).toEqual([1,2,3,4]);
  await expect(client.batch(["INSERT INTO probe VALUES (5)", "INSERT INTO probe VALUES (1)"])).rejects.toThrow(/UNIQUE/);
  expect((await client.execute("SELECT id FROM probe WHERE id=5")).rows).toEqual([]);
});

it("recovers a native writer after a different connection temporarily owns the file lock", async () => {
  const { client } = connection;
  await client.execute("CREATE TABLE probe (id INTEGER PRIMARY KEY)");
  const other = createDbConnection({ url: "file:" + path.join(directory, "explicit.db") });
  try {
    await other.pragmasReady;
    const tx = await other.client.transaction();
    await tx.execute("INSERT INTO probe VALUES (1)");
    const release = new Promise<void>((resolve, reject) => {
      setTimeout(() => tx.commit().then(resolve, reject), 25);
    });
    await Promise.all([
      release,
      client.execute("INSERT INTO probe VALUES (2)"),
      client.batch(["INSERT INTO probe VALUES (3)"]),
    ]);
    await expect(client.batch(["INSERT INTO probe VALUES (4)"])).resolves.toBeDefined();
    expect((await client.execute("SELECT COUNT(*) AS n FROM probe")).rows[0]?.n).toBe(4);
  } finally {
    other.client.close();
  }
});

it("queues other writers and reconnect behind a long transaction while WAL reads continue", async () => {
  const { client } = connection;
  await client.execute("CREATE TABLE probe (id INTEGER PRIMARY KEY)");
  const first = await client.transaction();
  await first.execute("INSERT INTO probe VALUES (1)");

  const competing = Promise.allSettled([
    client.execute("INSERT INTO probe VALUES (2)"),
    client.batch(["INSERT INTO probe VALUES (3)"]),
    client.transaction().then(async (second) => {
      try {
        await second.execute("INSERT INTO probe VALUES (4)");
        await second.commit();
      } finally {
        second.close();
      }
    }),
  ]);
  try {
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect((await client.execute("SELECT id FROM probe")).rows).toEqual([]);
    client.reconnect();
    let reconnected = false;
    const ready = connection.pragmasReady.then(() => { reconnected = true; });
    await new Promise((resolve) => setImmediate(resolve));
    expect(reconnected).toBe(false);
    await first.execute("INSERT INTO probe VALUES (5)");
    await first.commit();
    expect((await competing).map(result => result.status)).toEqual(["fulfilled", "fulfilled", "fulfilled"]);
    await ready;
    expect((await client.execute("SELECT id FROM probe ORDER BY id")).rows.map(row => row.id)).toEqual([1,2,3,4,5]);
  } finally {
    first.close();
  }
});

it.each(["rollback", "close"] as const)("releases a queued write exactly once after transaction %s", async (finish) => {
  const { client } = connection;
  await client.execute("CREATE TABLE probe (id INTEGER PRIMARY KEY)");
  const first = await client.transaction();
  await first.execute("INSERT INTO probe VALUES (1)");
  const pending = client.execute("INSERT INTO probe VALUES (2)");
  await first[finish]();
  first.close();
  await first.rollback();
  await pending;
  expect((await client.execute("SELECT id FROM probe")).rows.map(row => row.id)).toEqual([2]);
});

it("releases a transaction ended by SQLite's automatic conflict rollback", async () => {
  const { client } = connection;
  await client.execute("CREATE TABLE probe (id INTEGER PRIMARY KEY)");
  const tx = await client.transaction();
  await tx.execute("INSERT INTO probe VALUES (1)");
  await expect(tx.execute("INSERT OR ROLLBACK INTO probe VALUES (1)")).rejects.toThrow(/UNIQUE/);
  expect(tx.closed).toBe(true);
  await client.batch(["INSERT INTO probe VALUES (1)"]);
});

it("recovers a busy deferred transaction without replaying its statements", async () => {
  const { client } = connection;
  await client.execute("CREATE TABLE probe (id INTEGER PRIMARY KEY)");
  const other = createDbConnection({ url: "file:" + path.join(directory, "explicit.db") });
  const tx = await client.transaction("deferred");
  try {
    await tx.execute("SELECT id FROM probe");
    await other.client.execute("INSERT INTO probe VALUES (1)");
    await expect(tx.batch(["INSERT INTO probe VALUES (2)"])).rejects.toMatchObject({ code: "SQLITE_BUSY" });
  } finally {
    await tx.rollback();
    other.client.close();
  }
  await client.batch(["INSERT INTO probe VALUES (3)"]);
  expect((await client.execute("SELECT id FROM probe ORDER BY id")).rows.map(row => row.id)).toEqual([1,3]);
});

it("propagates a busy commit and restores the writer before the next queued operation", async () => {
  const { client } = connection;
  await client.execute("CREATE TABLE probe (id INTEGER PRIMARY KEY)");
  // Keep the app file in WAL. A reader on an attached rollback-journal
  // file lets BEGIN and INSERT succeed, then deterministically blocks COMMIT.
  const auxiliary = path.join(directory, "journal.db");
  const other = createClient({ url: "file:" + auxiliary, timeout: 0 });
  try {
    await other.execute("PRAGMA journal_mode = DELETE");
    await other.execute("CREATE TABLE markers (id INTEGER PRIMARY KEY)");
    await other.execute("INSERT INTO markers VALUES (9)");
    await client.execute("ATTACH DATABASE ? AS aux", [auxiliary]);
    const reader = await other.transaction("deferred");
    try {
      await reader.execute("SELECT id FROM markers");
      const tx = await client.transaction();
      await tx.execute("INSERT INTO probe VALUES (1)");
      await tx.execute("INSERT INTO aux.markers VALUES (1)");
      await expect(tx.commit()).rejects.toMatchObject({ code: "SQLITE_BUSY" });
      expect(tx.closed).toBe(true);
    } finally {
      await reader.rollback();
    }
    // ATTACH is handle-scoped. The first subsequent writer must already be fresh.
    await expect(client.executeMultiple("DETACH DATABASE aux")).rejects.toThrow(/no such database/);
    await client.batch(["INSERT INTO probe VALUES (2)"]);
    expect((await client.execute("SELECT id FROM probe")).rows.map(row => row.id)).toEqual([2]);
    expect((await other.execute("SELECT id FROM markers")).rows.map(row => row.id)).toEqual([9]);
  } finally {
    other.close();
  }
});

it("client close releases the held transaction, rejects queued writes and can reconnect", async () => {
  const { client } = connection;
  await client.execute("CREATE TABLE probe (id INTEGER PRIMARY KEY)");
  const tx = await client.transaction();
  await tx.execute("INSERT INTO probe VALUES (1)");
  const queued = client.execute("INSERT INTO probe VALUES (2)");
  client.close();
  expect(tx.closed).toBe(true);
  client.reconnect();
  await expect(queued).rejects.toMatchObject({ code: "CLIENT_CLOSED" });
  await client.execute("INSERT INTO probe VALUES (3)");
  expect((await client.execute("SELECT id FROM probe")).rows.map(row => row.id)).toEqual([3]);
});
