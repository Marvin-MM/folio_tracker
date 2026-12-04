import { existsSync } from "node:fs";
import path from "node:path";

/**
 * Walks up from `startDir` (default `process.cwd()`) to locate the monorepo root
 * (identified by `turbo.json`). Returns `null` outside a Turborepo workspace
 * (for example, inside the production VPS Docker container).
 */
export function findMonorepoRoot(startDir: string = process.cwd()): string | null {
  let current = path.resolve(/* turbopackIgnore: true */ startDir);
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ current, "turbo.json"))) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

export interface LoadMonorepoEnvOptions {
  /** Current workspace/app directory to check before falling back to the monorepo root. */
  readonly appDir?: string;
  /** Optional explicit monorepo root override (defaults to walking up for `turbo.json`). */
  readonly rootDir?: string | null;
  /** Optional `NODE_ENV` override (defaults to `process.env.NODE_ENV ?? "development"`). */
  readonly nodeEnv?: string;
  /** Strictly for unit-testing this loader inside Vitest. Never enable in runtime code. */
  readonly allowInTest?: boolean;
}

/**
 * Loads `.env*` files following Next.js precedence WITHOUT overwriting any
 * already-set `process.env` variable (so shell / CI / Vercel / Docker always win).
 *
 * Effective precedence (highest -> lowest):
 * 1. Pre-existing `process.env` (Vercel, Docker `env_file`, CI, explicit shell overrides)
 * 2. App-local `.env.<NODE_ENV>.local` -> `.env.local` -> `.env.<NODE_ENV>` -> `.env`
 * 3. Monorepo root `.env.<NODE_ENV>.local` -> `.env.local` -> `.env.<NODE_ENV>` -> `.env`
 *
 * Hermetic tests (`NODE_ENV === "test"` or `VITEST === "true"`) skip loading automatically.
 */
export function loadMonorepoEnv(options: LoadMonorepoEnvOptions = {}): string[] {
  if (typeof process.loadEnvFile !== "function" || process.env.VERCEL === "1") {
    return [];
  }

  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV ?? "development";
  const isTest = nodeEnv === "test" || process.env.VITEST === "true";
  if (isTest && !options.allowInTest) {
    return [];
  }

  const appDir = path.resolve(/* turbopackIgnore: true */ options.appDir ?? process.cwd());
  const rootDir =
    options.rootDir !== undefined ? options.rootDir : findMonorepoRoot(appDir);

  const fileNames = [
    `.env.${nodeEnv}.local`,
    ".env.local",
    `.env.${nodeEnv}`,
    ".env",
  ];

  const searchDirs: string[] = [appDir];
  if (rootDir && path.resolve(rootDir) !== appDir) {
    searchDirs.push(path.resolve(rootDir));
  }

  const loaded: string[] = [];
  for (const dir of searchDirs) {
    for (const fileName of fileNames) {
      const candidate = path.join(/* turbopackIgnore: true */ dir, fileName);
      if (existsSync(/* turbopackIgnore: true */ candidate)) {
        process.loadEnvFile(/* turbopackIgnore: true */ candidate);
        loaded.push(candidate);
      }
    }
  }

  return loaded;
}

/**
 * Canonically anchors relative SQLite `file:` URLs (such as `file:local.db`)
 * to the monorepo root so `apps/web`, `apps/agent-api`, `packages/db`, and
 * root CLI scripts all share one local SQLite file instead of creating separate
 * databases per package CWD.
 *
 * Remote URLs (`libsql://`, `https://`), absolute `file:` paths (`file:/...`),
 * and in-memory URLs (`file::memory:`, `?mode=memory`) are returned verbatim.
 */
export function resolveMonorepoDatabaseUrl(
  rawUrl: string,
  startDir: string = process.cwd()
): string {
  if (!rawUrl.startsWith("file:")) {
    return rawUrl;
  }

  const rest = rawUrl.slice("file:".length);
  if (
    !rest ||
    rest.startsWith("/") ||
    rest.startsWith(":memory:") ||
    /^[A-Za-z]:[\\/]/.test(rest) ||
    /[?&]mode=memory(?:&|$)/.test(rest)
  ) {
    return rawUrl;
  }

  const rootDir = findMonorepoRoot(startDir);
  if (!rootDir) {
    return rawUrl;
  }

  const suffixIndex = rest.search(/[?#]/);
  const relativeFilePath = suffixIndex === -1 ? rest : rest.slice(0, suffixIndex);
  const suffix = suffixIndex === -1 ? "" : rest.slice(suffixIndex);
  const absolutePath = path.resolve(rootDir, relativeFilePath);
  return `file:${absolutePath}${suffix}`;
}
