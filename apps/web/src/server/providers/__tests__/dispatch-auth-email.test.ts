import { MIGRATIONS_DIR } from "@repo/db/migrations";
import { expect, it, vi } from "vitest";
import { dispatchAuthEmail } from "../dispatch-auth-email";

it("awaits verification delivery outside a Next request", async () => {
  const send = vi.fn(async () => {});
  await dispatchAuthEmail("verification", send);
  expect(send).toHaveBeenCalledOnce();
});

it.each(["verification", "password_reset"] as const)("redacts %s errors inside a scheduled callback", async (kind) => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const send = vi.fn(async () => { throw new Error("private provider details"); });
  let scheduled: (() => unknown) | undefined;
  try {
    await dispatchAuthEmail(kind, send, (task) => {
      if (typeof task === "function") scheduled = task;
    });
    expect(send).not.toHaveBeenCalled();
    expect(scheduled).toBeDefined();
    await scheduled!();
    expect(send).toHaveBeenCalledOnce();
    expect(log.mock.calls).toEqual([["Auth email delivery failed", { kind }]]);
  } finally {
    log.mockRestore();
  }
});

it("runs Better Auth signup and reset callbacks directly without a Next request", { timeout: 20_000 }, async () => {
  const verification = vi.fn(async () => {});
  const reset = vi.fn(async () => {});
  vi.doMock("@repo/core/providers/auth-email-dispatcher", () => ({
    createAuthEmailDispatcher: () => ({
      sendVerificationEmail: verification,
      sendPasswordResetEmail: reset,
    }),
  }));
  vi.stubEnv("BETTER_AUTH_SECRET", "test-only-disposable-better-auth-integration");
  try {
    const { db } = await import("@repo/db");
    const { migrate } = await import("drizzle-orm/libsql/migrator");
    await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
    const { auth } = await import("@/server/auth");
    const email = "direct-api@example.test";
    const user = await auth.api.signUpEmail({
      body: { name: "Test", email, password: "disposable-test-password" },
    });
    expect(user.user.emailVerified).toBe(false);
    expect(verification).toHaveBeenCalledOnce();
    await auth.api.requestPasswordReset({ body: { email } });
    expect(reset).toHaveBeenCalledOnce();
  } finally {
    vi.doUnmock("@repo/core/providers/auth-email-dispatcher");
    vi.unstubAllEnvs();
  }
});
