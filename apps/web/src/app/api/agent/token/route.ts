import { unstable_rethrow } from "next/navigation";
import { NextResponse } from "next/server";
import {
  ForbiddenError,
  UnauthorizedError,
} from "@repo/core/dal/errors";
import {
  buildRateLimitHeaders,
  defaultRateLimiter,
  type RateLimiter,
} from "@repo/core/providers/redis/rate-limiter";
import {
  requireSession,
  resolveLiveUserShellStatus,
  type AuthenticatedContext,
  type LiveUserShellStatus,
} from "@/server/dal/auth-guard";
import {
  AgentJwtConfigError,
  signAgentJwt,
  type AgentJwtSignConfig,
} from "@/server/security/agent-jwt";

const PRIVATE_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store",
};

export interface AgentTokenHandlerDeps {
  getSession?: () => Promise<AuthenticatedContext>;
  getLiveStatus?: (userId: string) => Promise<LiveUserShellStatus>;
  rateLimiter?: RateLimiter;
  jwtConfig?: AgentJwtSignConfig;
}

export async function handleAgentTokenPost(
  deps: AgentTokenHandlerDeps = {}
): Promise<NextResponse> {
  const getSession = deps.getSession ?? (() => requireSession());
  const getLiveStatus =
    deps.getLiveStatus ?? ((userId: string) => resolveLiveUserShellStatus(userId));
  const rateLimiter = deps.rateLimiter ?? defaultRateLimiter;

  try {
    const auth = await getSession();
    const rateLimit = await rateLimiter.limit("agent_token", auth.user.id);
    const rateHeaders = buildRateLimitHeaders(rateLimit);

    if (!rateLimit.allowed) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: "RATE_LIMITED",
            message: "Too many agent token requests. Please wait a moment.",
          },
        },
        {
          status: 429,
          headers: {
            ...PRIVATE_NO_STORE_HEADERS,
            ...rateHeaders,
          },
        }
      );
    }

    const liveStatus = await getLiveStatus(auth.user.id);
    if (liveStatus.isSuspended) {
      throw new ForbiddenError("This account has been suspended.");
    }

    const issued = await signAgentJwt(
      {
        userId: auth.user.id,
        role: liveStatus.isAdmin ? "admin" : "user",
        timezone: liveStatus.timezone ?? auth.user.timezone ?? "UTC",
      },
      deps.jwtConfig
    );

    return NextResponse.json(issued, {
      status: 200,
      headers: {
        ...PRIVATE_NO_STORE_HEADERS,
        ...rateHeaders,
      },
    });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof UnauthorizedError) {
      return NextResponse.json(
        { ok: false, error: { code: error.code, message: error.message } },
        { status: 401, headers: PRIVATE_NO_STORE_HEADERS }
      );
    }
    if (error instanceof ForbiddenError) {
      return NextResponse.json(
        { ok: false, error: { code: error.code, message: error.message } },
        { status: 403, headers: PRIVATE_NO_STORE_HEADERS }
      );
    }
    if (error instanceof AgentJwtConfigError) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            code: error.code,
            message: "AI Agent bridge is not configured on this server.",
          },
        },
        { status: 503, headers: PRIVATE_NO_STORE_HEADERS }
      );
    }

    console.error(
      "Agent token issuance error:",
      error instanceof Error ? error.message : "Unknown error"
    );
    return NextResponse.json(
      {
        ok: false,
        error: {
          code: "INTERNAL_ERROR",
          message: "Unable to issue agent session token.",
        },
      },
      { status: 500, headers: PRIVATE_NO_STORE_HEADERS }
    );
  }
}

export async function POST(): Promise<NextResponse> {
  return handleAgentTokenPost();
}
