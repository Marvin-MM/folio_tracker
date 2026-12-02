// @vitest-environment jsdom

import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ForbiddenError } from "@repo/core/dal/errors";
import { createUiAgentBridge } from "@/lib/ui-agent/bridge";
import { AgentInput } from "@/components/ui-agent/agent-input";
import { AiControlPlaneView } from "../ai-control-plane-view";

const notFoundMock = vi.fn(() => {
  throw new Error("NEXT_NOT_FOUND_404");
});

vi.mock("next/navigation", () => ({
  notFound: () => notFoundMock(),
  redirect: vi.fn(),
  usePathname: () => "/app/admin/ai",
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

const requireAdminMock = vi.fn();
vi.mock("@/server/dal/auth-guard", () => ({
  requireAdmin: () => requireAdminMock(),
}));

vi.mock("@/components/shell/workspace-chrome-context", () => ({
  useWorkspaceUserId: () => "admin-user-1",
  useWorkspaceChrome: () => ({
    openQuickCapture: () => {},
    notifications: [],
    unreadCount: 0,
    timezone: "UTC",
  }),
}));

vi.mock("@/components/shell/notification-bell", () => ({
  NotificationBell: () => null,
}));

beforeAll(() => {
  HTMLElement.prototype.showPopover = function () {};
  HTMLElement.prototype.hidePopover = function () {};
  Element.prototype.getAnimations = () => [];
  Element.prototype.scrollIntoView = function () {};
  Element.prototype.checkVisibility = () => true;
  Element.prototype.getClientRects = () => [] as unknown as DOMRectList;
  document.elementFromPoint = () => null;
  document.elementsFromPoint = () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Admin AI Control Plane RBAC & data-agent-hidden isolation", () => {
  it("returns 404 (notFound) when a regular user opens /app/admin/ai or AdminLayout", async () => {
    requireAdminMock.mockRejectedValue(
      new ForbiddenError("Admin access required.")
    );

    const { AdminLayoutGuard } = await import(
      "@/components/admin/admin-layout-guard"
    );
    await expect(AdminLayoutGuard({ children: null })).rejects.toThrow(
      "NEXT_NOT_FOUND_404"
    );
    expect(notFoundMock).toHaveBeenCalledTimes(1);

    const { default: AdminAiPage } = await import(
      "@/app/app/admin/ai/page"
    );
    await expect(AdminAiPage()).rejects.toThrow("NEXT_NOT_FOUND_404");
    expect(notFoundMock).toHaveBeenCalledTimes(2);
  });

  it("returns FORBIDDEN on Admin AI server actions for non-admin users", async () => {
    requireAdminMock.mockRejectedValue(
      new ForbiddenError("Admin access required.")
    );

    const { adminCreateAiProviderAction, adminProbeAiModelAction } =
      await import("@/actions/admin-ai");

    const createRes = await adminCreateAiProviderAction({
      slug: "groq",
      displayName: "Groq",
      adapterType: "groq",
      baseUrl: "https://api.groq.com/openai/v1",
      isEnabled: true,
    });
    expect(createRes.ok).toBe(false);
    if (!createRes.ok) {
      expect(createRes.error.code).toBe("FORBIDDEN");
    }

    const probeRes = await adminProbeAiModelAction({ modelRowId: "mod-1" });
    expect(probeRes.ok).toBe(false);
  });

  it("completely hides the Admin AI Control Plane and credential inputs from @ui-sdk/core/agent snapshots via data-agent-hidden", async () => {
    const bridge = createUiAgentBridge();

    render(
      <div>
        <AgentInput label="Visible workspace search" defaultValue="Tasks" />
        <div data-agent-hidden>
          <AiControlPlaneView
            vaultConfigured
            initialData={{
              providers: [
                {
                  id: "prov-1",
                  slug: "groq",
                  displayName: "Groq",
                  adapterType: "groq",
                  baseUrl: "https://api.groq.com/openai/v1",
                  isEnabled: true,
                  createdAt: 1,
                  updatedAt: 1,
                },
              ],
              credentials: [
                {
                  id: "cred-1",
                  providerId: "prov-1",
                  label: "Groq Free Key #1",
                  scope: "platform_free",
                  keyLast4: "9876",
                  weight: 100,
                  rpmLimit: 30,
                  rpdLimit: null,
                  tpmLimit: 8000,
                  tpdLimit: null,
                  isEnabled: true,
                  createdAt: 1,
                  updatedAt: 1,
                },
              ],
              models: [],
              routingRules: [],
              quotaSettings: {
                id: "default",
                dailyStandardTurns: 40,
                dailyResearchRuns: 5,
                maxStepsPerTurn: 6,
                updatedAt: 1,
              },
              usageTelemetry: [],
              runtime: {
                reachable: true,
                snapshot: {
                  cooldowns: [],
                  telemetry: [],
                  backend: "memory",
                  timestampMs: 1,
                },
              },
              fetchedAtMs: 1,
            }}
          />
        </div>
      </div>
    );

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const snapshot = bridge.agent.snapshot();
    const labels = snapshot.map((e) => e.label).filter(Boolean);

    expect(labels).toContain("Visible workspace search");
    expect(labels.join(" ")).not.toContain("Groq");
    expect(labels.join(" ")).not.toContain("Add Key Slot");
    expect(labels.join(" ")).not.toContain("Seed Defaults");
    expect(labels.join(" ")).not.toContain("9876");
  });
});
