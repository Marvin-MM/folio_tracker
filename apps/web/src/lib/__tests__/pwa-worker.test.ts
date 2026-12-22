import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { GET as offlineWorker } from "@/app/pwa-offline.js/route";
import { pwaDocument } from "@/lib/pwa-document";

const origin = "https://folio.example";
const source = readFileSync("public/sw.js", "utf8");

async function worker(fetch = vi.fn()) {
  const listeners = new Map<string, (event: unknown) => void>();
  const openWindow = vi.fn();
  const showNotification = vi.fn(async () => undefined);
  const subscribe = vi.fn();
  const imported = await offlineWorker().text();
  const self = {
    location: new URL(origin),
    clients: { matchAll: async () => [], openWindow },
    registration: { showNotification, pushManager: { subscribe } },
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
  };
  const context = {
    self, fetch, URL, Headers, Response, AbortController, setTimeout, clearTimeout,
    importScripts: (url: string) => {
      expect(url).toBe("/pwa-offline.js");
      runInNewContext(imported, { self });
    },
  };
  runInNewContext(source, context);
  function send(type: string, event: unknown) { listeners.get(type)!(event); }
  function navigate(path: string, controller = new AbortController(), referrer = "") {
    const request = { url: origin + path, method: "GET", mode: "navigate", signal: controller.signal, referrer };
    const result = new Promise<Response>((resolve) => send("fetch", { request, respondWith: resolve }));
    return { request, result };
  }
  return { openWindow, showNotification, subscribe, send, navigate };
}

afterEach(() => vi.useRealTimers());

it("opens workspace and invite notification links and uses the inbox for malformed destinations", async () => {
  const { send, openWindow } = await worker();
  for (const deepLink of [undefined, null, "", "  ", 42, "/", "/explore", "https://other.example/app"]) {
    await new Promise(resolve => send("notificationclick", {
      notification: { close() {}, data: { deepLink } }, waitUntil: resolve,
    }));
    expect(openWindow).toHaveBeenLastCalledWith(origin + "/app/inbox");
  }
  for (const path of ["/app/settings/notifications?source=test#push", "/invite/account.example"]) {
    await new Promise(resolve => send("notificationclick", {
      notification: { close() {}, data: { deepLink: "  " + path } }, waitUntil: resolve,
    }));
    expect(openWindow).toHaveBeenLastCalledWith(origin + path);
  }
});

it("passes public navigations through intact and propagates cancellation of a workspace navigation", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response("public"));
  const { navigate } = await worker(fetch);
  const page = navigate("/explore");
  expect(await (await page.result).text()).toBe("public");
  expect(fetch).toHaveBeenCalledWith(page.request);
  fetch.mockImplementation((_request, { signal }: { signal: AbortSignal }) =>
    new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
  );
  const controller = new AbortController();
  const result = expect(navigate("/app/inbox", controller).result).rejects.toMatchObject({ name: "AbortError" });
  controller.abort();
  await result;
});

it("serves the full offline document after eight seconds with cache storage absent and allows a longer retry", async () => {
  vi.useFakeTimers();
  const fetch = vi.fn((_request, { signal }: { signal: AbortSignal }) =>
    new Promise<Response>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)))
  );
  const { navigate } = await worker(fetch);
  const path = "/app/inbox?section=tasks";
  const first = navigate(path);
  await vi.advanceTimersByTimeAsync(8_000);
  const fallback = await first.result;
  expect(fallback.status).toBe(503);
  expect(fallback.headers.get("Cache-Control")).toBe("private, no-store");
  expect(fallback.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(fallback.headers.get("X-Frame-Options")).toBe("DENY");
  expect(await fallback.text()).toEqual(await pwaDocument("offline").text());
  const otherTab = navigate(path);
  const retry = navigate(path, new AbortController(), origin + "/offline?retry");
  await vi.advanceTimersByTimeAsync(9_500);
  expect((await otherTab.result).status).toBe(503);
  expect(fetch.mock.lastCall?.[1].signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(20_500);
  expect((await retry.result).status).toBe(503);
});

const quickAction = (action: string) => ({
  action,
  notification: { close() {}, tag: "reminder-r1", data: { reminderId: "r1", entityType: "task", entityId: "t1", deepLink: "/app/today?task=t1" } },
});

it.each([
  ["snooze_15m", { action: "snooze_15m", reminderId: "r1" }],
  ["mark_done", { action: "mark_done", taskId: "t1" }],
])("completes %s quietly from the notification", async (action, body) => {
  const fetch = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
  const { send, showNotification, openWindow } = await worker(fetch);
  await new Promise((resolve) => send("notificationclick", { ...quickAction(action), waitUntil: (work: Promise<unknown>) => work.then(resolve) }));
  expect(fetch.mock.calls[0]![0]).toBe("/api/reminders/quick-action");
  expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual(body);
  expect(showNotification).not.toHaveBeenCalled();
  expect(openWindow).not.toHaveBeenCalled();
});

it.each([
  ["signed out", () => Promise.resolve(new Response("{}", { status: 401 })), /signed out/],
  ["item gone", () => Promise.resolve(new Response("{}", { status: 404 })), /no longer available/],
  ["server error", () => Promise.resolve(new Response("{}", { status: 500 })), /went wrong/],
  ["offline", () => Promise.reject(new TypeError("Failed to fetch")), /offline/],
])("tells the user when a quick action fails: %s", async (_name, respond, message) => {
  const { send, showNotification } = await worker(vi.fn(respond));
  await new Promise((resolve) => send("notificationclick", { ...quickAction("mark_done"), waitUntil: (work: Promise<unknown>) => work.then(resolve) }));
  expect(showNotification).toHaveBeenCalledWith("Task not marked done", expect.objectContaining({
    body: expect.stringMatching(message), tag: "reminder-r1",
    data: expect.objectContaining({ deepLink: origin + "/app/today?task=t1" }),
  }));
});

it("moves the device to its new push subscription when the browser replaces it", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response("{}"));
  const { send, subscribe } = await worker(fetch);
  const next = { endpoint: "https://push.example/new", toJSON: () => ({ keys: { p256dh: "key", auth: "secret" } }) };
  const old = { endpoint: "https://push.example/old", options: { applicationServerKey: "vapid" } };
  subscribe.mockResolvedValue(next);
  for (const newSubscription of [next, null]) {
    await new Promise((resolve) => send("pushsubscriptionchange", { oldSubscription: old, newSubscription, waitUntil: (work: Promise<unknown>) => work.then(resolve) }));
    expect(fetch.mock.lastCall![0]).toBe("/api/push/refresh");
    expect(JSON.parse(fetch.mock.lastCall![1].body)).toEqual({ oldEndpoint: old.endpoint, endpoint: next.endpoint, p256dh: "key", auth: "secret" });
  }
  expect(subscribe).toHaveBeenCalledTimes(1);
  // With no old subscription there is nothing to swap; the app repairs it on the next visit.
  await new Promise((resolve) => send("pushsubscriptionchange", { oldSubscription: null, newSubscription: next, waitUntil: (work: Promise<unknown>) => work.then(resolve) }));
  expect(fetch).toHaveBeenCalledTimes(2);
});
