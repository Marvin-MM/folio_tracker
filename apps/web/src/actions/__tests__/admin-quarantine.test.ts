import { beforeEach, expect, it, vi } from "vitest";
import { ForbiddenError } from "@repo/core/dal/errors";
import { adminRetryNotificationQuarantineAction } from "../admin";

const { guard, retry } = vi.hoisted(() => ({ guard: vi.fn(), retry: vi.fn() }));
vi.mock("@/server/dal/auth-guard", () => ({ requireAdmin: guard }));
vi.mock("@/server/services/admin-service", () => ({ adminService: { retryQuarantinedNotifications: retry } }));
beforeEach(() => {
  guard.mockReset();
  retry.mockReset();
});

it("rejects a malformed cursor with a validation result before consulting the admin session", async () => {
  const result = await adminRetryNotificationQuarantineAction({ id: "", createdAt: -1 });
  expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR" } });
  expect(guard).not.toHaveBeenCalled();
  expect(retry).not.toHaveBeenCalled();
});

it("requires an admin for a valid cursor and passes the authorized actor and cursor to recovery", async () => {
  const cursor = { id: "after-event", createdAt: 100 };
  guard.mockRejectedValueOnce(new ForbiddenError());
  expect(await adminRetryNotificationQuarantineAction(cursor)).toMatchObject({ ok: false, error: { code: "FORBIDDEN" } });
  expect(retry).not.toHaveBeenCalled();
  guard.mockResolvedValue({ user: { id: "admin" } });
  const recovered = { delivered: 1, unreadable: 0, next: null };
  retry.mockResolvedValue(recovered);
  expect(await adminRetryNotificationQuarantineAction(cursor)).toEqual({ ok: true, data: recovered });
  expect(retry).toHaveBeenCalledWith("admin", cursor);
  await adminRetryNotificationQuarantineAction();
  expect(retry).toHaveBeenLastCalledWith("admin", undefined);
});
