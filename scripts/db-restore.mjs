#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { restoreSnapshot, localDatabasePath } from "./local-sqlite-snapshot.mjs";

if (!process.argv[2]) throw new Error("Usage: pnpm db:restore <backup-file>");
process.umask(0o077);
const dbPath = localDatabasePath();
const source = path.resolve(process.argv[2]);
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
await restoreSnapshot(source, dbPath);
console.log(`Restored ${source} -> ${dbPath}`);
