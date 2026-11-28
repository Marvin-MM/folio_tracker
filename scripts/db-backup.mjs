#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { createSnapshot, localDatabasePath } from "./local-sqlite-snapshot.mjs";

process.umask(0o077);
const dbPath = localDatabasePath();
const backupsDir = path.resolve(".backups");
fs.mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
const stagingDir = fs.mkdtempSync(path.join(backupsDir, ".snapshot-"));
try {
  const snapshot = path.join(stagingDir, "snapshot.db");
  await createSnapshot(dbPath, snapshot);
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const published = path.join(backupsDir, `folio-db-${timestamp}.db`);
  fs.linkSync(snapshot, published);
  console.log(published);
} finally {
  fs.rmSync(stagingDir, { recursive: true, force: true });
}
