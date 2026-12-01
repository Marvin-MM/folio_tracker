import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, linkSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MIGRATIONS_DIR } from "../migrations";

const scripts = path.resolve(MIGRATIONS_DIR, "../../../scripts");
const initialHash = createHash("sha256").update(readFileSync(path.join(MIGRATIONS_DIR, "0000_common_karma.sql"))).digest("hex");
let dir: string;
let source: string;
let dest: string;
function database(file: string, value: string) {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE users(id TEXT PRIMARY KEY, email TEXT, email_verified INTEGER);
    CREATE TABLE __drizzle_migrations(id INTEGER PRIMARY KEY, hash TEXT, created_at INTEGER);
    CREATE TABLE child(user_id TEXT REFERENCES users(id));`);
  db.prepare("INSERT INTO __drizzle_migrations VALUES(1, ?, 1)").run(initialHash);
  db.prepare("INSERT INTO users VALUES(?, 'fixture@example.test', 1)").run(value);
  return db;
}
function snapshot(command: "backup" | "restore", ...args: string[]) {
  return execFileSync(process.execPath, [path.join(scripts, `db-${command}.mjs`), ...args], {
    cwd: dir,
    env: { ...process.env, TURSO_DATABASE_URL: "file:" + (command === "backup" ? source : dest), TURSO_SYNC_URL: "", TURSO_AUTH_TOKEN: "" },
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}
function ids(file: string) {
  const db = new DatabaseSync(file, { readOnly: true });
  try { return db.prepare("SELECT id FROM users ORDER BY id").all().map(row => row.id); }
  finally { db.close(); }
}
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "folio-snapshot-test-"));
  source = path.join(dir, "source.db");
  dest = path.join(dir, "target.db");
  database(dest, "original").close();
});
afterEach(() => rmSync(dir, { force: true, recursive: true }));

it("backs up a live WAL and recovers committed data in an offline WAL without its shared-memory file", () => {
  const db = database(source, "source");
  try {
    db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; INSERT INTO users VALUES ('wal', 'wal@example.test', 1)");
    const saved = snapshot("backup");
    expect(ids(saved)).toEqual(["source", "wal"]);
    const offline = path.join(dir, "offline.db");
    copyFileSync(source, offline);
    copyFileSync(source + "-wal", offline + "-wal");
    snapshot("restore", offline);
    expect(existsSync(offline + "-shm")).toBe(false);
    expect(ids(dest)).toEqual(["source", "wal"]);
  } finally { db.close(); }
});

it("rejects an unrelated SQLite file without overwriting the destination", () => {
  const unrelated = new DatabaseSync(source);
  unrelated.exec("CREATE TABLE books(id INTEGER PRIMARY KEY)");
  unrelated.close();
  expect(() => snapshot("restore", source)).toThrow(/migrated Folio/);
  expect(ids(dest)).toEqual(["original"]);
});

it("rejects a different migration history without overwriting the destination", () => {
  const lookalike = database(source, "unrelated");
  lookalike.exec("UPDATE __drizzle_migrations SET hash='another-application'");
  lookalike.close();
  expect(() => snapshot("restore", source)).toThrow(/migrated Folio/);
  expect(ids(dest)).toEqual(["original"]);
});

it("rejects broken foreign keys on backup and restore", () => {
  const broken = database(source, "source");
  broken.exec("PRAGMA foreign_keys=OFF; INSERT INTO child VALUES ('missing')");
  broken.close();
  expect(() => snapshot("restore", source)).toThrow(/foreign_key_check/);
  expect(() => snapshot("backup")).toThrow(/foreign_key_check/);
  expect(ids(dest)).toEqual(["original"]);
});

it("rejects restoring a hard link onto the same database", () => {
  const alias = path.join(dir, "alias.db");
  linkSync(dest, alias);
  expect(() => snapshot("restore", alias)).toThrow(/same database/);
  expect(ids(dest)).toEqual(["original"]);
});
