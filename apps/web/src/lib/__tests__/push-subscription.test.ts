// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetPushEnrolment, keepPushSubscriptionAlive, readPushEnrolment, rememberPushEnrolment } from "@/lib/push-subscription";

const subscription = (endpoint: string) => ({ endpoint, toJSON: () => ({ keys: { p256dh: "key", auth: "secret" } }) });

describe("keepPushSubscriptionAlive", () => {
  const getSubscription = vi.fn();
  const subscribe = vi.fn();
  const sync = vi.fn();
  const run = (userId = "mira") => keepPushSubscriptionAlive({ userId, vapidPublicKey: "BEl6", sync });

  beforeEach(() => {
    window.localStorage.clear();
    [getSubscription, subscribe, sync].forEach((mock) => mock.mockReset());
    sync.mockResolvedValue("refreshed");
    vi.stubGlobal("PushManager", class {});
    vi.stubGlobal("Notification", { permission: "granted" });
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true, value: { getRegistration: async () => ({ pushManager: { getSubscription, subscribe } }) },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("does nothing while the enrolled subscription is unchanged", async () => {
    rememberPushEnrolment({ userId: "mira", endpoint: "https://push/a" });
    getSubscription.mockResolvedValue(subscription("https://push/a"));
    expect(await run()).toBe("current");
    expect(sync).not.toHaveBeenCalled();
  });

  it("saves a replaced subscription and remembers it", async () => {
    rememberPushEnrolment({ userId: "mira", endpoint: "https://push/a" });
    getSubscription.mockResolvedValue(subscription("https://push/b"));
    expect(await run()).toBe("refreshed");
    expect(sync).toHaveBeenCalledWith(expect.objectContaining({ endpoint: "https://push/b", previousEndpoint: "https://push/a" }));
    expect(readPushEnrolment()).toEqual({ userId: "mira", endpoint: "https://push/b" });
  });

  it("subscribes again when an enrolled browser lost its subscription", async () => {
    rememberPushEnrolment({ userId: "mira", endpoint: "https://push/a" });
    getSubscription.mockResolvedValue(null);
    subscribe.mockResolvedValue(subscription("https://push/c"));
    expect(await run()).toBe("refreshed");
    expect(readPushEnrolment()?.endpoint).toBe("https://push/c");
  });

  it("never enrols someone who turned push off, signed out, or is a different person", async () => {
    getSubscription.mockResolvedValue(null);
    rememberPushEnrolment({ userId: "mira", endpoint: "https://push/a" });
    expect(await run("teo")).toBe("idle");
    forgetPushEnrolment();
    expect(await run()).toBe("idle");
    expect(subscribe).not.toHaveBeenCalled();
    expect(sync).not.toHaveBeenCalled();
  });

  it("adopts a browser enrolled before this record existed only if the server knows it", async () => {
    getSubscription.mockResolvedValue(subscription("https://push/a"));
    sync.mockResolvedValueOnce("not_enrolled");
    expect(await run()).toBe("not_enrolled");
    expect(readPushEnrolment()).toBeNull();
    sync.mockResolvedValueOnce("current");
    expect(await run()).toBe("current");
    expect(readPushEnrolment()?.endpoint).toBe("https://push/a");
  });

  it("stays idle without notification permission", async () => {
    vi.stubGlobal("Notification", { permission: "default" });
    rememberPushEnrolment({ userId: "mira", endpoint: "https://push/a" });
    expect(await run()).toBe("idle");
    expect(getSubscription).not.toHaveBeenCalled();
  });
});
