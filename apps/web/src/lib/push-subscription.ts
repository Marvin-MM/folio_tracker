/**
 * Browser push subscriptions can be replaced by the browser at any time. These
 * helpers remember which endpoint this browser enrolled, so a replacement can be
 * recognised and saved without ever re-enrolling someone who turned push off.
 */
const MARKER_KEY = "folio-push-enrolment";

export interface PushEnrolment {
  readonly userId: string;
  readonly endpoint: string;
}

export interface PushSubscriptionInput {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
  readonly userAgent: string;
}

export type SyncPushResult = "current" | "refreshed" | "not_enrolled";

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const rawData = window.atob((base64String + padding).replace(/-/g, "+").replace(/_/g, "/"));
  const output = new Uint8Array(new ArrayBuffer(rawData.length));
  for (let index = 0; index < rawData.length; index += 1) output[index] = rawData.charCodeAt(index);
  return output;
}

export function readPushEnrolment(): PushEnrolment | null {
  try {
    const value = JSON.parse(window.localStorage.getItem(MARKER_KEY) ?? "null") as Partial<PushEnrolment> | null;
    return typeof value?.userId === "string" && typeof value.endpoint === "string" ? { userId: value.userId, endpoint: value.endpoint } : null;
  } catch {
    return null;
  }
}

export function rememberPushEnrolment(enrolment: PushEnrolment): void {
  try {
    window.localStorage.setItem(MARKER_KEY, JSON.stringify(enrolment));
  } catch {
    // Private windows can refuse storage; push still works until the browser replaces the subscription.
  }
}

export function forgetPushEnrolment(): void {
  try {
    window.localStorage.removeItem(MARKER_KEY);
  } catch {
    // Nothing was stored.
  }
}

export function toPushSubscriptionInput(subscription: PushSubscription): PushSubscriptionInput | null {
  const { keys } = subscription.toJSON();
  if (!subscription.endpoint || !keys?.p256dh || !keys.auth) return null;
  return { endpoint: subscription.endpoint, p256dh: keys.p256dh, auth: keys.auth, userAgent: navigator.userAgent.slice(0, 240) };
}

/**
 * Runs once when the workspace opens. If this browser's subscription changed or
 * vanished since the user enabled push here, the new one is saved in its place.
 */
export async function keepPushSubscriptionAlive(params: {
  readonly userId: string;
  readonly vapidPublicKey: string | undefined;
  readonly sync: (input: PushSubscriptionInput & { previousEndpoint: string | null }) => Promise<SyncPushResult | null>;
}): Promise<SyncPushResult | "idle"> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "idle";
  if (Notification.permission !== "granted") return "idle";
  const registration = await navigator.serviceWorker.getRegistration("/");
  if (!registration) return "idle";

  const marker = readPushEnrolment();
  const enrolled = marker?.userId === params.userId ? marker : null;
  let subscription = await registration.pushManager.getSubscription();
  // The same endpoint may have been removed from another device on purpose, so it is never re-added.
  if (enrolled && subscription?.endpoint === enrolled.endpoint) return "current";
  if (!subscription) {
    if (!enrolled || !params.vapidPublicKey) return "idle";
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(params.vapidPublicKey),
    });
  }
  const input = toPushSubscriptionInput(subscription);
  if (!input) return "idle";
  const result = await params.sync({ ...input, previousEndpoint: enrolled?.endpoint ?? null });
  if (result === "current" || result === "refreshed") rememberPushEnrolment({ userId: params.userId, endpoint: input.endpoint });
  return result ?? "idle";
}
