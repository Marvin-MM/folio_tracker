/* Folio Service Worker — Web Push, Notification Quick Actions & Public-Only Offline Fallback */

importScripts("/pwa-offline.js");

const PUBLIC_CACHE_PREFIX = "folio-public-";
const PUBLIC_CACHE_NAME = PUBLIC_CACHE_PREFIX + "v4";
const LAUNCH_URL = "/launch";
const NAVIGATION_TIMEOUT_MS = 8_000;
const RETRY_TIMEOUT_MS = 30_000;
const retryReferrer = new URL("/offline?retry", self.location.origin).href;

function isWorkspaceOrLogin(path) {
  return path === "/app" || path.startsWith("/app/") || path === "/login";
}

// Only the public launch document enters Cache Storage.
async function fetchLaunch() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const response = await fetch(LAUNCH_URL, {
      credentials: "omit", cache: "no-store", redirect: "error", signal: controller.signal,
    });
    if (!response.ok || !response.headers.get("Content-Type")?.includes("text/html")) {
      throw new Error("Public PWA launch document unavailable");
    }
    // Bound the complete read of this small static page, including its body.
    const body = await response.arrayBuffer();
    const headers = new Headers(response.headers);
    headers.delete("Content-Encoding");
    headers.delete("Content-Length");
    return new Response(body, { headers });
  } finally {
    clearTimeout(timer);
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(PUBLIC_CACHE_NAME);
    await cache.put(LAUNCH_URL, await fetchLaunch());
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key.startsWith(PUBLIC_CACHE_PREFIX) && key !== PUBLIC_CACHE_NAME)
      .map((key) => caches.delete(key)));
    await self.clients.claim();
  })());
});

async function readPublicDocument(path) {
  try {
    return await caches.match(path, { cacheName: PUBLIC_CACHE_NAME });
  } catch {
    return undefined;
  }
}

function offlineResponse() {
  // An empty Response.url keeps the original URL and query available to Retry.
  return new Response(self.FOLIO_OFFLINE_HTML, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
    },
  });
}

async function navigate(request, url) {
  if (!isWorkspaceOrLogin(url.pathname)) {
    try {
      return await fetch(request);
    } catch (error) {
      if (request.signal.aborted) throw error;
      return offlineResponse();
    }
  }

  // Only a navigation initiated by the offline Retry link gets the longer
  // deadline. A second tab requesting the same URL keeps its own deadline.
  const retry = request.referrer === retryReferrer;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (request.signal.aborted) abort();
  else request.signal.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, retry ? RETRY_TIMEOUT_MS : NAVIGATION_TIMEOUT_MS);
  try {
    return await fetch(request, { signal: controller.signal });
  } catch (error) {
    if (request.signal.aborted) throw error;
    return offlineResponse();
  } finally {
    clearTimeout(timer);
    request.signal.removeEventListener("abort", abort);
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET" || request.mode !== "navigate") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/") ||
      url.pathname.startsWith("/invite/")) return;

  if (url.pathname === LAUNCH_URL && !url.search) {
    // Return local launch UI immediately, and refresh it across app-only deploys.
    const cached = readPublicDocument(LAUNCH_URL);
    const fresh = fetchLaunch();
    event.waitUntil(Promise.all([cached, fresh]).then(([hit, response]) => {
      const forCache = hit ? response : response.clone();
      return caches.open(PUBLIC_CACHE_NAME).then(cache => cache.put(LAUNCH_URL, forCache));
    }).catch(() => {}));
    event.respondWith(cached.then(hit => hit ?? fresh.catch(offlineResponse)));
    return;
  }

  // Keep workspace HTML network-first. A stalled connection must eventually
  // expose Retry; a slow response body can still stream once its headers arrive.
  event.respondWith(navigate(request, url));
});

self.addEventListener("push", (event) => {
  if (!event.data) return;

  let payload = {
    title: "Folio Reminder",
    body: "You have a scheduled reminder.",
    deepLink: "/app/inbox",
    reminderId: null,
    entityType: "task",
    entityId: null,
  };

  try {
    const parsed = event.data.json();
    payload = { ...payload, ...parsed };
  } catch {
    payload.body = event.data.text() || payload.body;
  }

  const isSystemNudge =
    payload.entityType === "system_nudge" ||
    (payload.data && payload.data.type === "system_nudge");
  const actions = [{ action: "open", title: "Open" }];

  if (!isSystemNudge && payload.reminderId) {
    actions.push({ action: "snooze_15m", title: "Snooze 15m" });
  }

  if (!isSystemNudge && payload.entityType === "task" && payload.entityId) {
    actions.push({ action: "mark_done", title: "Mark Done" });
  }

  const resolvedDeepLink = payload.url || payload.deepLink || "/app/inbox";
  const nudgeId =
    payload.data && typeof payload.data.nudgeId === "string"
      ? payload.data.nudgeId
      : null;

  const options = {
    body: payload.body,
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    tag: payload.tag
      ? String(payload.tag)
      : payload.reminderId
        ? `folio-reminder-${payload.reminderId}`
        : `folio-notif-${payload.deliveryKey || Date.now()}`,
    renotify: true,
    data: {
      deepLink: resolvedDeepLink,
      reminderId: payload.reminderId || null,
      entityType: payload.entityType || null,
      entityId: payload.entityId || null,
      nudgeId,
      type:
        payload.data && typeof payload.data.type === "string"
          ? payload.data.type
          : null,
    },
    actions,
  };

  event.waitUntil(
    self.registration.showNotification(payload.title, options).then(() => {
      notifyOpenTabs({ type: "notification_received" });
    })
  );
});

function notifyOpenTabs(payload) {
  try {
    if (typeof BroadcastChannel !== "undefined") {
      const channel = new BroadcastChannel("folio-sw-sync");
      channel.postMessage(payload);
      channel.close();
    }
  } catch {
    // Ignore broadcast errors in restricted contexts
  }
}

function notificationTarget(raw) {
  const inbox = new URL("/app/inbox", self.location.origin).href;
  if (typeof raw !== "string" || !raw.trim()) return inbox;
  try {
    const url = new URL(raw.trim(), self.location.origin);
    if (url.origin === self.location.origin && url.protocol === self.location.protocol &&
        (url.pathname === "/app" || url.pathname.startsWith("/app/") || url.pathname.startsWith("/invite/"))) {
      return url.href;
    }
  } catch {
    // Notifications created by older releases may carry a malformed link.
  }
  return inbox;
}

/**
 * Snooze and Mark Done run without opening the app. If the request cannot be
 * completed (offline, signed out, item gone), say so instead of failing silently:
 * the user believes the reminder was handled.
 */
async function runQuickAction(body, notification, targetUrl) {
  let failure = "You appear to be offline. Tap to open Folio and try again.";
  try {
    const response = await fetch("/api/reminders/quick-action", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (response.ok) {
      notifyOpenTabs({ type: "reminder_quick_action", ...body });
      return;
    }
    failure = response.status === 401
      ? "You are signed out. Tap to sign in and finish this."
      : response.status === 403 || response.status === 404
        ? "This item is no longer available."
        : "Something went wrong. Tap to open Folio and try again.";
  } catch {
    // Keep the offline message.
  }
  await self.registration.showNotification(
    body.action === "snooze_15m" ? "Reminder not snoozed" : "Task not marked done",
    {
      body: failure,
      icon: "/icons/icon-192.png",
      badge: "/icons/icon-192.png",
      tag: notification.tag || "folio-quick-action",
      data: { ...(notification.data || {}), deepLink: targetUrl },
    }
  );
}

/** Browsers may replace a push subscription at any time; without this, reminders would stop arriving. */
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    const previous = event.oldSubscription;
    if (!previous) return; // The app repairs this case the next time it opens.
    const next = event.newSubscription || (await self.registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: previous.options.applicationServerKey,
    }));
    const { keys } = next.toJSON();
    await fetch("/api/push/refresh", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ oldEndpoint: previous.endpoint, endpoint: next.endpoint, p256dh: keys.p256dh, auth: keys.auth }),
    });
  })().catch(() => undefined));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();

  const data = event.notification.data || {};
  const targetUrl = notificationTarget(data.deepLink);

  if (event.action === "snooze_15m" && data.reminderId) {
    event.waitUntil(
      runQuickAction({ action: "snooze_15m", reminderId: data.reminderId }, event.notification, targetUrl)
    );
    return;
  }

  if (event.action === "mark_done" && data.entityType === "task" && data.entityId) {
    event.waitUntil(
      runQuickAction({ action: "mark_done", taskId: data.entityId }, event.notification, targetUrl)
    );
    return;
  }

  const openTasks = [
    self.clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then(async (windowClients) => {
        const existing = windowClients.find((client) => client.url === targetUrl);
        if (existing) return existing.focus();
        const client = windowClients.find(
          (client) => new URL(client.url).origin === self.location.origin
        );
        if (client) {
          const navigated = await client.navigate(targetUrl).catch(() => null);
          if (navigated) return navigated.focus();
        }
        return self.clients.openWindow(targetUrl);
      }),
  ];

  if (typeof data.nudgeId === "string" && data.nudgeId.length > 0) {
    openTasks.push(
      fetch("/api/nudges/opened", {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nudgeId: data.nudgeId }),
      }).catch(() => undefined)
    );
  }

  event.waitUntil(Promise.all(openTasks));
});
