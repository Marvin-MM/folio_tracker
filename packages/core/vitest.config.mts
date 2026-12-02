import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    testTimeout: 15_000,
    env: {
      TURSO_DATABASE_URL: ":memory:",
      TURSO_SYNC_URL: "",
      TURSO_AUTH_TOKEN: "",
      NOTIFICATION_OUTBOX_SECRET: "disposable-vitest-outbox-key",
    },
    include: ["src/**/*.test.ts"],
    globals: false,
  },
});
