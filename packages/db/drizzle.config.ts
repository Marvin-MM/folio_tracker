import { existsSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "drizzle-kit";

const envCandidates = [
  path.resolve(".env.local"),
  path.resolve(".env"),
  path.resolve("../../.env.local"),
  path.resolve("../../.env"),
];

for (const candidate of envCandidates) {
  if (existsSync(candidate)) {
    process.loadEnvFile(candidate);
    break;
  }
}

const configuredUrl = process.env.TURSO_DATABASE_URL || "file:../../local.db";
const url = configuredUrl.startsWith("file:")
  ? process.env.TURSO_SYNC_URL?.trim() || configuredUrl
  : configuredUrl;
const authToken = process.env.TURSO_AUTH_TOKEN || undefined;

export default defineConfig({
  dialect: "turso",
  schema: "./src/schema/index.ts",
  out: "./drizzle",
  dbCredentials: {
    url,
    ...(authToken ? { authToken } : {}),
  },
  strict: true,
  verbose: true,
});
