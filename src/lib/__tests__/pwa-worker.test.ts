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
  const imported = await offlineWorker().text();
  const self = {
    location: new URL(origin),
    clients: { matchAll: async () => [], openWindow },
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
  return { openWindow, send, navigate };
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
