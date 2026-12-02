import { defineConfig } from "drizzle-kit";
import { loadMonorepoEnv, resolveMonorepoDatabaseUrl } from "./src/env";

loadMonorepoEnv();

const configuredUrl = resolveMonorepoDatabaseUrl(
  process.env.TURSO_DATABASE_URL || "file:local.db"
);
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
