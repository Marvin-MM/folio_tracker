import { beforeEach, describe, expect, it, vi } from "vitest";
import { ForbiddenError } from "@repo/core/dal/errors";

const {
  requireAdminMock,
  requireSessionMock,
  getAdminAnalyticsMock,
  runAdminDryRunMock,
  upsertPushMock,
  ensurePrefsMock,
} = vi.hoisted(() => ({
  requireAdminMock: vi.fn(),
  requireSessionMock: vi.fn(),
  getAdminAnalyticsMock: vi.fn(),
  runAdminDryRunMock: vi.fn(),
  upsertPushMock: vi.fn(),
  ensurePrefsMock: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/server/dal/auth-guard", () => ({
  requireAdmin: requireAdminMock,
  requireSession: requireSessionMock,
}));
vi.mock("@repo/core/services/system-nudge-service", () => ({
  systemNudgeService: {
    getAdminAnalytics: getAdminAnalyticsMock,
    runAdminDryRun: runAdminDryRunMock,
  },
}));
vi.mock("@repo/core/dal/notification-repository", () => ({
  notificationRepository: {
    upsertPushSubscription: upsertPushMock,
  },
}));
vi.mock("@repo/core/dal/nudge-repository", () => ({
  nudgeRepository: {
    ensureUserPreferences: ensurePrefsMock,
  },
}));

import {
  getAdminNudgeAnalyticsAction,
  runAdminNudgeDryRunAction,
} from "../nudges";
import { savePushSubscriptionAction } from "../notifications";

describe("Admin nudge actions & push enrollment hook", () => {
  beforeEach(() => {
    requireAdminMock.mockReset();
    requireSessionMock.mockReset();
    getAdminAnalyticsMock.mockReset();
    runAdminDryRunMock.mockReset();
    upsertPushMock.mockReset();
    ensurePrefsMock.mockReset();
  });

  it("blocks non-admin callers on Admin nudge analytics and dry-run actions", async () => {
    requireAdminMock.mockRejectedValue(new ForbiddenError());

    const analyticsRes = await getAdminNudgeAnalyticsAction({ days: 7 });
    expect(analyticsRes).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
    expect(getAdminAnalyticsMock).not.toHaveBeenCalled();

    const dryRunRes = await runAdminNudgeDryRunAction();
    expect(dryRunRes).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
    expect(runAdminDryRunMock).not.toHaveBeenCalled();
  });

  it("allows verified admins to fetch analytics and run anonymized dry-runs", async () => {
    requireAdminMock.mockResolvedValue({ user: { id: "admin-1", role: "admin" } });
    getAdminAnalyticsMock.mockResolvedValue({ periodDays: 30 });
    runAdminDryRunMock.mockResolvedValue({ totalPushUsers: 4, eligibleNextTick: 2 });

    const analyticsRes = await getAdminNudgeAnalyticsAction({ days: 30 });
    expect(analyticsRes).toEqual({ ok: true, data: { periodDays: 30 } });

    const dryRunRes = await runAdminNudgeDryRunAction();
    expect(dryRunRes).toEqual({
      ok: true,
      data: { totalPushUsers: 4, eligibleNextTick: 2 },
    });
  });

  it("enrolls push subscribers via ensureUserPreferences (ON CONFLICT DO NOTHING)", async () => {
    requireSessionMock.mockResolvedValue({ user: { id: "user-1" } });
    upsertPushMock.mockResolvedValue({
      id: "sub-1",
      endpoint: "https://fcm.googleapis.com/fcm/send/test-endpoint",
      userAgent: "Chrome",
      createdAt: 1_700_000_000_000,
    });
    ensurePrefsMock.mockResolvedValue({ userId: "user-1", enabled: true });

    const res = await savePushSubscriptionAction({
      endpoint: "https://fcm.googleapis.com/fcm/send/test-endpoint",
      p256dh: "p256dh-abc",
      auth: "auth-xyz",
      userAgent: "Chrome",
    });

    expect(res.ok).toBe(true);
    expect(ensurePrefsMock).toHaveBeenCalledWith("user-1");
  });
});
