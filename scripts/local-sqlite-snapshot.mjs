import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { backup, DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export function localDatabasePath() {
  for (const name of [".env.local", ".env"]) {
    if (fs.existsSync(name)) process.loadEnvFile(name);
  }
  const url = process.env.TURSO_DATABASE_URL || "file:local.db";
  if (!url.startsWith("file:") || process.env.TURSO_SYNC_URL?.trim()) {
    throw new Error("This command requires an authoritative local SQLite file.");
  }
  if (url.includes("?") || url.includes("#") || url === "file::memory:") {
    throw new Error("Use a persistent SQLite file path for this command.");
  }
  return url.startsWith("file://")
    ? fileURLToPath(url)
    : path.resolve(decodeURIComponent(url.slice(5)));
}

function checkPaths(sourcePath, destinationPath) {
  const source = fs.statSync(sourcePath);
  if (!source.isFile() || source.size < 100) throw new Error("Invalid SQLite source file.");
  if (fs.existsSync(destinationPath)) {
    const destination = fs.statSync(destinationPath);
    if (source.dev === destination.dev && source.ino === destination.ino) {
      throw new Error("Source and destination are the same database.");
    }
  }
}

function validateSnapshot(db) {
  const checks = db.prepare("PRAGMA quick_check").all();
  if (checks.length !== 1 || checks[0].quick_check !== "ok") {
    throw new Error("Snapshot failed SQLite quick_check.");
  }
  const tables = db.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('users', '__drizzle_migrations')"
  ).all();
  const migration = fs.readFileSync(new URL("../packages/db/drizzle/0000_common_karma.sql", import.meta.url));
  const firstHash = createHash("sha256").update(migration).digest("hex");
  if (tables.length !== 2 || !db.prepare("SELECT 1 FROM __drizzle_migrations WHERE hash = ? LIMIT 1").get(firstHash)) {
    throw new Error("Expected a migrated Folio database.");
  }
  db.prepare("SELECT id, email, email_verified FROM users LIMIT 0").all();
  if (db.prepare("PRAGMA foreign_key_check").get()) {
    throw new Error("Snapshot failed SQLite foreign_key_check.");
  }
}

async function onlineCopy(source, destination) {
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    await backup(db, destination);
  } finally {
    db.close();
  }
}

// destination is a new private staging file owned by db-backup.
export async function createSnapshot(source, destination) {
  checkPaths(source, destination);
  await onlineCopy(source, destination);
  const snapshot = new DatabaseSync(destination, { readOnly: true });
  try {
    validateSnapshot(snapshot);
  } finally {
    snapshot.close();
  }
}

function fileVersion(file) {
  const { dev, ino, size, mtimeNs, ctimeNs } = fs.statSync(file, { bigint: true });
  return [dev, ino, size, mtimeNs, ctimeNs].join("/");
}

// An offline recovery set may contain committed WAL frames but no shared-memory
// index. SQLite rebuilds that transient index in the private writable directory.
function copyOfflineWal(source, directory) {
  const files = [source, source + "-wal"];
  const versions = files.map(fileVersion);
  const copy = path.join(directory, "wal-recovery.db");
  fs.copyFileSync(source, copy);
  fs.copyFileSync(source + "-wal", copy + "-wal");
  fs.chmodSync(copy, 0o600);
  fs.chmodSync(copy + "-wal", 0o600);
  if (files.some((file, i) => fileVersion(file) !== versions[i]) || fs.existsSync(source + "-shm")) {
    throw new Error("Recovery files changed during restore. Use a quiescent recovery set.");
  }
  return copy;
}

export async function restoreSnapshot(source, destination) {
  checkPaths(source, destination);
  const directory = fs.mkdtempSync(path.join(tmpdir(), "folio-restore-"));
  try {
    const hasUnindexedWal = fs.existsSync(source + "-wal") && !fs.existsSync(source + "-shm");
    const input = hasUnindexedWal ? copyOfflineWal(source, directory) : source;
    const stable = path.join(directory, "validated.db");
    await createSnapshot(input, stable);
    // SQLite's backup transaction commits the exact validated pages to the target.
    await onlineCopy(stable, destination);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
