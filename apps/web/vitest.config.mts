import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    environment: "node",
    testTimeout: 15_000,
    env: {
      TURSO_DATABASE_URL: ":memory:",
      TURSO_SYNC_URL: "",
      TURSO_AUTH_TOKEN: "",
      NOTIFICATION_OUTBOX_SECRET: "disposable-vitest-outbox-key",
    },
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    globals: false,
  },
});
