import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { pwaDocumentHtml } from "@/lib/pwa-document";

function script(kind: "launch" | "offline") {
  return pwaDocumentHtml(kind).match(/<script>([\s\S]+?)<\/script>/)![1]!;
}

it("paints the neutral launch screen before entering the authenticated route", () => {
  const frames: Array<() => void> = [];
  const replace = vi.fn();
  runInNewContext(script("launch"), {
    requestAnimationFrame: (callback: () => void) => frames.push(callback), location: { replace },
  });
  frames.shift()!();
  expect(replace).not.toHaveBeenCalled();
  frames.shift()!();
  expect(replace).toHaveBeenCalledWith("/app/inbox");
  expect(pwaDocumentHtml("launch")).toContain("Opening Folio");
  expect(pwaDocumentHtml("launch")).toContain("<svg ");
  expect(pwaDocumentHtml("launch")).not.toContain(">F</b>");
  expect(pwaDocumentHtml("offline")).toContain("<svg ");
});

afterEach(() => vi.useRealTimers());

function offlinePage(path = "/app/settings/notifications?q=1#push") {
  vi.useFakeTimers();
  const origin = "https://folio.example";
  const originalUrl = origin + path;
  const location = Object.assign(new URL(originalUrl), { replace: vi.fn(), reload: vi.fn() });
  const history = {
    state: null,
    replaceState: vi.fn((_state: unknown, _title: string, url: string) => {
      location.href = new URL(url, location).href;
    }),
  };
  const retry = Object.assign(new EventTarget(), {
    href: origin + "/app/inbox", setAttribute: vi.fn(), removeAttribute: vi.fn(),
  });
  const status = { textContent: "Check your connection and try again." };
  const page = new EventTarget();
  runInNewContext(script("offline"), {
    document: { getElementById: (id: string) => id === "retry" ? retry : status },
    history, location, setTimeout, clearTimeout, addEventListener: page.addEventListener.bind(page),
  });
  function click() { retry.dispatchEvent(new Event("click")); }
  return { page, click, status, retry, history, location, originalUrl };
}

it("coalesces clicks and recovers the original URL and control after a stopped retry", () => {
  const { click, status, retry, location, originalUrl } = offlinePage();
  click();
  click();
  expect(location.replace).toHaveBeenCalledTimes(1);
  expect(location.replace).toHaveBeenCalledWith(originalUrl);
  expect(status.textContent).toBe("Retrying connection…");
  expect(retry.setAttribute).toHaveBeenCalledWith("aria-disabled", "true");
  vi.advanceTimersByTime(30_000);
  expect(status.textContent).toBe("Retrying connection…");
  vi.advanceTimersByTime(2_000);
  expect(location.href).toBe(originalUrl);
  expect(status.textContent).toBe("Check your connection and try again.");
  expect(retry.removeAttribute).toHaveBeenCalledWith("aria-disabled");
  click();
  expect(location.replace).toHaveBeenCalledTimes(2);
  expect(location.replace).toHaveBeenLastCalledWith(originalUrl);
});

it("clears recovery on departure and re-enables Retry when restored from the back-forward cache", () => {
  const { click, page, status, location, originalUrl } = offlinePage();
  click();
  page.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: false }));
  expect(status.textContent).toBe("Retrying connection…");
  page.dispatchEvent(new Event("pagehide"));
  expect(vi.getTimerCount()).toBe(0);
  page.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
  expect(location.href).toBe(originalUrl);
  expect(status.textContent).toBe("Check your connection and try again.");
});

it("retries a fragment with a network reload when history writes are restricted", () => {
  const { click, history, location, originalUrl } = offlinePage();
  history.replaceState.mockImplementation(() => { throw new DOMException("Restricted", "SecurityError"); });
  click();
  expect(location.reload).toHaveBeenCalledOnce();
  expect(location.replace).not.toHaveBeenCalled();
  expect(location.href).toBe(originalUrl);
});

it("opens the inbox from the direct offline page even if history writes are restricted", () => {
  const { click, history, location, retry } = offlinePage("/offline");
  history.replaceState.mockImplementation(() => { throw new DOMException("Restricted", "SecurityError"); });
  click();
  expect(location.replace).toHaveBeenCalledWith(retry.href);
  expect(location.reload).not.toHaveBeenCalled();
});
