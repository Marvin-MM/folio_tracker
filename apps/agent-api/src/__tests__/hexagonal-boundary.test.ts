import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function collectTsFiles(dir: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dir)) return results;

  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTsFiles(full));
    } else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
      results.push(full);
    }
  }
  return results;
}

function extractImports(source: string): string[] {
  const imports: string[] = [];
  const pattern =
    /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g;
  for (const match of source.matchAll(pattern)) {
    if (match[1]) imports.push(match[1]);
  }
  const dynamicPattern = /import\(\s*["']([^"']+)["']\s*\)/g;
  for (const match of source.matchAll(dynamicPattern)) {
    if (match[1]) imports.push(match[1]);
  }
  return imports;
}

const FORBIDDEN_INFRA_PACKAGES = [
  /^elysia(?:\/|$)/,
  /^@elysiajs\//,
  /^drizzle-orm(?:\/|$)/,
  /^@libsql\//,
  /^ai(?:\/|$)/,
  /^@ai-sdk\//,
  /^ioredis(?:\/|$)/,
  /^@upstash\//,
  /^jose(?:\/|$)/,
  /^@huggingface\//,
  /^@repo\/db(?:\/|$)/,
  /^@repo\/core(?:\/|$)/,
  /^next(?:\/|$)/,
  /^react(?:\/|$)/,
];

describe("Hexagonal Architecture Boundary Guard (apps/agent-api)", () => {
  it("keeps src/domain/ strictly free of Elysia, Drizzle, AI SDK, Redis, jose, ONNX, and fetch", () => {
    const domainDir = path.join(srcRoot, "domain");
    const files = collectTsFiles(domainDir);
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      const rel = path.relative(srcRoot, file);
      const specifiers = extractImports(content);

      for (const specifier of specifiers) {
        for (const forbidden of FORBIDDEN_INFRA_PACKAGES) {
          expect(
            forbidden.test(specifier),
            `${rel} illegally imports "${specifier}" inside domain/`
          ).toBe(false);
        }
        expect(
          specifier.startsWith("node:"),
          `${rel} should not import Node built-in "${specifier}" inside pure domain/`
        ).toBe(false);
      }

      expect(
        /\bfetch\s*\(/.test(content),
        `${rel} illegally invokes fetch() inside domain/`
      ).toBe(false);
    }
  });

  it("keeps src/application/ dependent only on domain/ and @repo/contracts", () => {
    const appDir = path.join(srcRoot, "application");
    const files = collectTsFiles(appDir);
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const content = fs.readFileSync(file, "utf8");
      const rel = path.relative(srcRoot, file);
      const specifiers = extractImports(content);

      for (const specifier of specifiers) {
        const isRelative = specifier.startsWith(".");
        const isContracts =
          specifier === "@repo/contracts" ||
          specifier.startsWith("@repo/contracts/");

        expect(
          isRelative || isContracts,
          `${rel} illegally imports external package "${specifier}" inside application/`
        ).toBe(true);

        if (isRelative) {
          expect(
            specifier.includes("/adapters/"),
            `${rel} illegally imports adapters ("${specifier}") from application/`
          ).toBe(false);
        }
      }
    }
  });
});
