import { existsSync } from "node:fs";
import path from "node:path";
import type { NextConfig } from "next";

/**
 * Load shared monorepo root `.env*` files as a fallback behind pre-existing
 * `process.env` (Vercel / CI / shell) and app-local `apps/web/.env*` files.
 * Keeps a single root `.env.local` for local dev without duplicating secrets.
 */
function loadMonorepoRootEnv(): void {
  if (typeof process.loadEnvFile !== "function") return;
  const nodeEnv = process.env.NODE_ENV ?? "development";
  if (nodeEnv === "test" || process.env.VITEST === "true") return;

  const repoRoot = path.join(__dirname, "../..");
  for (const fileName of [
    `.env.${nodeEnv}.local`,
    ".env.local",
    `.env.${nodeEnv}`,
    ".env",
  ]) {
    const candidate = path.join(repoRoot, fileName);
    if (existsSync(candidate)) {
      process.loadEnvFile(candidate);
    }
  }
}

loadMonorepoRootEnv();

const isProd = process.env.NODE_ENV === "production";

function parseOrigin(rawUrl: string | undefined): string | null {
  const trimmed = rawUrl?.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).origin;
  } catch {
    return null;
  }
}

const agentApiOrigin = parseOrigin(process.env.NEXT_PUBLIC_AGENT_API_URL);

const cspDirectives = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isProd ? "" : " 'unsafe-eval'"} https://accounts.google.com`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://lh3.googleusercontent.com https://*.googleusercontent.com",
  "font-src 'self' data:",
  `connect-src 'self'${agentApiOrigin ? ` ${agentApiOrigin}` : ""} https://accounts.google.com https://oauth2.googleapis.com https://fcm.googleapis.com https://*.push.services.mozilla.com https://web.push.apple.com https://*.notify.windows.com`,
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "frame-src 'self' https://accounts.google.com",
  "form-action 'self' https://accounts.google.com",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  ...(isProd ? ["upgrade-insecure-requests"] : []),
];

const contentSecurityPolicy = cspDirectives.join("; ");

const nextConfig: NextConfig = {
  cacheComponents: true,
  transpilePackages: ["@repo/db", "@repo/core", "@repo/contracts"],
  outputFileTracingRoot: path.join(__dirname, "../../"),
  logging: {
    serverFunctions: false,
    incomingRequests: {
      ignore: [
        /\/(?:api\/auth|invite|verify-email|reset-password|forgot-password|login|register)(?:[/?]|$)/,
        /[?&](?:token|callbackURL)=/i,
      ],
    },
  },
  partialPrefetching: true,
  serverExternalPackages: ["@libsql/client", "web-push", "ioredis"],
  images: {
    formats: ["image/avif", "image/webp"],
  },
  experimental: {
    optimizePackageImports: ["radix-ui", "lucide-react", "date-fns"],
    // Allow 60s client Router Cache reuse for visited dynamic App Router views
    // while TanStack Query manages fine-grained stale-while-revalidate & invalidation.
    staleTimes: {
      dynamic: 60,
      static: 180,
    },
    // Allow 20,000-row habit history imports (~1.2–1.6 MB raw CSV/grid) cleanly
    serverActions: {
      bodySizeLimit: "2mb",
    },
  },
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          {
            key: "Content-Type",
            value: "application/javascript; charset=utf-8",
          },
          {
            key: "Cache-Control",
            value: "no-cache, no-store, must-revalidate",
          },
          {
            key: "Service-Worker-Allowed",
            value: "/",
          },
        ],
      },
      {
        source: "/manifest.webmanifest",
        headers: [
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
        ],
      },
      {
        source: "/icons/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=86400",
          },
        ],
      },
      {
        source: "/splash/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=86400",
          },
        ],
      },
      {
        source: "/api/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "private, no-store",
          },
        ],
      },
      {
        source: "/invite/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "private, no-store",
          },
        ],
      },
      {
        source: "/(.*)",
        headers: [
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "X-Frame-Options",
            value: "DENY",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          {
            key: "Content-Security-Policy",
            value: contentSecurityPolicy,
          },
        ],
      },
    ];
  },
};

export default nextConfig;
