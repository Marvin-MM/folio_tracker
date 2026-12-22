import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { isAllowedWebPushEndpoint } from "@/lib/web-push-endpoint";
import { requireSession } from "@/server/dal/auth-guard";
import { DalError } from "@repo/core/dal/errors";
import { notificationRepository } from "@repo/core/dal/notification-repository";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

const refreshSchema = z.object({
  oldEndpoint: z.string().url().max(2048),
  endpoint: z.string().url().max(2048).refine(isAllowedWebPushEndpoint),
  p256dh: z.string().min(1).max(512),
  auth: z.string().min(1).max(512),
});

const reply = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status, headers: NO_STORE_HEADERS });

/**
 * Called by the service worker when the browser replaces a push subscription.
 * It only swaps an endpoint the signed-in user already has, so it can never
 * enrol a device on its own.
 */
export async function POST(request: NextRequest) {
  try {
    const { user } = await requireSession();
    const parsed = refreshSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return reply({ ok: false, error: "Invalid push subscription payload." }, 400);
    const { oldEndpoint, ...next } = parsed.data;
    const replaced = await notificationRepository.replacePushSubscription(user.id, oldEndpoint, next);
    return replaced ? reply({ ok: true }) : reply({ ok: false, error: "Subscription not found." }, 404);
  } catch (error) {
    if (error instanceof DalError) return reply({ ok: false, error: error.message }, error.statusCode);
    return reply({ ok: false, error: "Unable to refresh the push subscription." }, 500);
  }
}
