import { beforeEach, describe, expect, it, vi } from "vitest";
import { ForbiddenError } from "@repo/core/dal/errors";

const {
  requireAdminMock,
  requireSessionMock,
  getAdminAnalyticsMock,
  runAdminDryRunMock,
  dispatchBatchPageMock,
  getAdminPipelineDiagnosticsMock,
  syncInngestAppNowMock,
  recordInngestSyncAuditMock,
  upsertPushMock,
  ensurePrefsMock,
} = vi.hoisted(() => ({
  requireAdminMock: vi.fn(),
  requireSessionMock: vi.fn(),
  getAdminAnalyticsMock: vi.fn(),
  runAdminDryRunMock: vi.fn(),
  dispatchBatchPageMock: vi.fn(),
  getAdminPipelineDiagnosticsMock: vi.fn(),
  syncInngestAppNowMock: vi.fn(),
  recordInngestSyncAuditMock: vi.fn(),
  upsertPushMock: vi.fn(),
  ensurePrefsMock: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers({ host: "folio.renult.xyz", "x-forwarded-proto": "https" })),
}));
vi.mock("@/server/dal/auth-guard", () => ({
  requireAdmin: requireAdminMock,
  requireSession: requireSessionMock,
}));
vi.mock("@repo/core/services/system-nudge-service", () => ({
  systemNudgeService: {
    getAdminAnalytics: getAdminAnalyticsMock,
    runAdminDryRun: runAdminDryRunMock,
    dispatchBatchPage: dispatchBatchPageMock,
    getAdminPipelineDiagnostics: getAdminPipelineDiagnosticsMock,
  },
}));
vi.mock("@/server/inngest/sync", () => ({
  syncInngestAppNow: syncInngestAppNowMock,
}));
vi.mock("@/server/services/admin-service", () => ({
  adminService: {
    recordInngestSyncAudit: recordInngestSyncAuditMock,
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
  runAdminNudgeTickNowAction,
  syncInngestFunctionsNowAction,
} from "../nudges";
import { savePushSubscriptionAction } from "../notifications";

describe("Admin nudge actions & push enrollment hook", () => {
  beforeEach(() => {
    requireAdminMock.mockReset();
    requireSessionMock.mockReset();
    getAdminAnalyticsMock.mockReset();
    runAdminDryRunMock.mockReset();
    dispatchBatchPageMock.mockReset();
    getAdminPipelineDiagnosticsMock.mockReset();
    syncInngestAppNowMock.mockReset();
    recordInngestSyncAuditMock.mockReset();
    upsertPushMock.mockReset();
    ensurePrefsMock.mockReset();
  });

  it("blocks non-admin callers on Admin nudge analytics, dry-run, sync, and manual tick actions", async () => {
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

    const syncRes = await syncInngestFunctionsNowAction();
    expect(syncRes).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
    expect(syncInngestAppNowMock).not.toHaveBeenCalled();

    const tickRes = await runAdminNudgeTickNowAction();
    expect(tickRes).toMatchObject({
      ok: false,
      error: { code: "FORBIDDEN" },
    });
    expect(dispatchBatchPageMock).not.toHaveBeenCalled();
  });

  it("allows verified admins to sync Inngest functions and inspect manual tick skip reasons", async () => {
    requireAdminMock.mockResolvedValue({ user: { id: "admin-1", role: "admin" } });
    syncInngestAppNowMock.mockResolvedValue({
      syncedAt: 1_796_600_000_000,
      ok: true,
      status: 200,
      modified: true,
      functionCount: 18,
      serveUrl: "https://folio.renult.xyz/api/inngest",
      message: "Updated",
    });
    recordInngestSyncAuditMock.mockResolvedValue(undefined);
    getAdminPipelineDiagnosticsMock.mockResolvedValue({ redisStatus: "healthy" });
    dispatchBatchPageMock.mockResolvedValue({
      candidatesChecked: 4,
      delivered: 0,
      failedExpired: 0,
      skipped: 4,
      skippedByReason: { quiet_hours: 2, recently_active: 2 },
      alreadyClaimed: 0,
      transientErrors: 0,
      lastUserId: "u4",
    });

    const syncRes = await syncInngestFunctionsNowAction();
    expect(syncRes.ok).toBe(true);
    expect(syncInngestAppNowMock).toHaveBeenCalledWith({
      requestOrigin: "https://folio.renult.xyz",
    });
    expect(recordInngestSyncAuditMock).toHaveBeenCalledWith(
      "admin-1",
      expect.objectContaining({ ok: true, functionCount: 18 })
    );

    const tickRes = await runAdminNudgeTickNowAction();
    expect(tickRes.ok).toBe(true);
    if (tickRes.ok) {
      expect(tickRes.data.tick.skippedByReason).toEqual({
        quiet_hours: 2,
        recently_active: 2,
      });
    }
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
