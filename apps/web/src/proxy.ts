import { getSessionCookie } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";
import { loginUrlFor, WORKSPACE_PATH_HEADER } from "@/lib/redirect";
import { getCanonicalLoopbackUrl } from "@/lib/loopback-url";

/**
 * Next.js 16 optimistic network-boundary redirect & cache-isolation proxy.
 *
 * SECURITY NOTE: This proxy checks only for the presence of a Better Auth
 * session cookie for fast UX redirects on `/app/*`. It is NEVER the sole
 * security boundary — every `/app/*` layout/page, Route Handler, and Server
 * Action independently enforces `requireSession()` inside the DAL.
 *
 * Also enforces `Cache-Control: private, no-store` on `/app/*` and `/invite/*`
 * so CDN/edge proxies can never cache authenticated views or invite tokens.
 *
 * Auth entry routes (`/login`, `/register`) intentionally validate sessions
 * server-side via `getOptionalSession()` rather than bouncing purely on cookie
 * presence, preventing stale/revoked cookies from creating a redirect loop.
 */
export function proxy(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;
  if (pathname === "/login" || pathname === "/register") {
    const canonical = getCanonicalLoopbackUrl(request.url, request.headers.get("host"), process.env.BETTER_AUTH_URL);
    if (canonical) {
      // Next dev can rewrite a loopback Location to a relative URL.
      const href = canonical.href.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
      return new NextResponse(
        `<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${href}"><title>Folio sign-in</title><a href="${href}">Continue to Folio sign-in</a></html>`,
        { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store" } },
      );
    }
  }

  if (pathname === "/app" || pathname.startsWith("/app/")) {
    const sessionCookie = getSessionCookie(request);
    const query = new URLSearchParams(searchParams);
    query.delete("_rsc");
    const target = query.size ? `${pathname}?${query}` : pathname;
    if (!sessionCookie) {
      const loginUrl = new URL(loginUrlFor(target), request.url);
      const redirectResponse = NextResponse.redirect(loginUrl);
      redirectResponse.headers.set("Cache-Control", "private, no-store");
      return redirectResponse;
    }

    // Only pass the actual request target to the server render. Layouts and
    // pages render concurrently and must agree on the expired-session redirect.
    const headers = new Headers(request.headers);
    headers.set(WORKSPACE_PATH_HEADER, target);
    const response = NextResponse.next({ request: { headers } });
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }

  if (pathname.startsWith("/invite/")) {
    const response = NextResponse.next();
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }

  // Unlisted operation token URLs must never be cached by edge/CDN proxies.
  if (pathname.startsWith("/ops/") && request.nextUrl.searchParams.has("token")) {
    const response = NextResponse.next();
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/app", "/app/:path*", "/login", "/register", "/invite/:path*", "/ops/:path*"],
};
