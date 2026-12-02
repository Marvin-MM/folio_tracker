import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  findMonorepoRoot,
  loadMonorepoEnv,
  resolveMonorepoDatabaseUrl,
} from "../env";

describe("monorepo env & local SQLite URL resolution", () => {
  const tempDirs: string[] = [];
  const touchedKeys = new Set<string>();

  function makeWorkspaceFixture(): {
    rootDir: string;
    webDir: string;
    apiDir: string;
  } {
    const rootDir = mkdtempSync(path.join(tmpdir(), "folio-env-monorepo-"));
    tempDirs.push(rootDir);
    const webDir = path.join(rootDir, "apps", "web");
    const apiDir = path.join(rootDir, "apps", "agent-api");
    mkdirSync(webDir, { recursive: true });
    mkdirSync(apiDir, { recursive: true });
    writeFileSync(path.join(rootDir, "turbo.json"), "{}\n", "utf8");
    return { rootDir, webDir, apiDir };
  }

  function setTempEnv(key: string, value: string | undefined) {
    touchedKeys.add(key);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  afterEach(() => {
    for (const key of touchedKeys) {
      delete process.env[key];
    }
    touchedKeys.clear();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { force: true, recursive: true });
    }
  });

  it("discovers the monorepo root from nested app directories", () => {
    const { rootDir, webDir, apiDir } = makeWorkspaceFixture();
    expect(findMonorepoRoot(webDir)).toBe(rootDir);
    expect(findMonorepoRoot(apiDir)).toBe(rootDir);
    expect(findMonorepoRoot(rootDir)).toBe(rootDir);
  });

  it("enforces strict precedence: shell > app .env.local > root .env.local > root .env", () => {
    const { rootDir, webDir } = makeWorkspaceFixture();
    writeFileSync(
      path.join(rootDir, ".env"),
      "FOLIO_TEST_A=root_env\nFOLIO_TEST_B=root_env\nFOLIO_TEST_C=root_env\nFOLIO_TEST_D=root_env\n",
      "utf8"
    );
    writeFileSync(
      path.join(rootDir, ".env.local"),
      "FOLIO_TEST_A=root_local\nFOLIO_TEST_B=root_local\nFOLIO_TEST_C=root_local\n",
      "utf8"
    );
    writeFileSync(
      path.join(webDir, ".env.local"),
      "FOLIO_TEST_A=app_local\nFOLIO_TEST_B=app_local\n",
      "utf8"
    );

    setTempEnv("FOLIO_TEST_A", "shell_override");
    setTempEnv("FOLIO_TEST_B", undefined);
    setTempEnv("FOLIO_TEST_C", undefined);
    setTempEnv("FOLIO_TEST_D", undefined);

    const loaded = loadMonorepoEnv({
      appDir: webDir,
      nodeEnv: "development",
      allowInTest: true,
    });

    expect(loaded).toEqual([
      path.join(webDir, ".env.local"),
      path.join(rootDir, ".env.local"),
      path.join(rootDir, ".env"),
    ]);
    expect(process.env.FOLIO_TEST_A).toBe("shell_override");
    expect(process.env.FOLIO_TEST_B).toBe("app_local");
    expect(process.env.FOLIO_TEST_C).toBe("root_local");
    expect(process.env.FOLIO_TEST_D).toBe("root_env");
  });

  it("skips loading .env.local automatically under Vitest / NODE_ENV=test", () => {
    const { rootDir, apiDir } = makeWorkspaceFixture();
    writeFileSync(
      path.join(rootDir, ".env.local"),
      "FOLIO_TEST_LEAK=should_not_load\n",
      "utf8"
    );
    setTempEnv("FOLIO_TEST_LEAK", undefined);

    const loaded = loadMonorepoEnv({ appDir: apiDir });
    expect(loaded).toEqual([]);
    expect(process.env.FOLIO_TEST_LEAK).toBeUndefined();
  });

  it("resolves relative file: SQLite URLs canonically to the monorepo root across all workspaces", () => {
    const { rootDir, webDir, apiDir } = makeWorkspaceFixture();
    const expected = `file:${path.join(rootDir, "local.db")}`;

    expect(resolveMonorepoDatabaseUrl("file:local.db", webDir)).toBe(expected);
    expect(resolveMonorepoDatabaseUrl("file:./local.db", apiDir)).toBe(expected);
    expect(
      resolveMonorepoDatabaseUrl("file:local.db?cache=shared", webDir)
    ).toBe(`${expected}?cache=shared`);

    // Remote, absolute, and in-memory URLs remain untouched
    expect(
      resolveMonorepoDatabaseUrl("libsql://folio-prod.turso.io", webDir)
    ).toBe("libsql://folio-prod.turso.io");
    expect(resolveMonorepoDatabaseUrl("file:/tmp/custom.db", webDir)).toBe(
      "file:/tmp/custom.db"
    );
    expect(resolveMonorepoDatabaseUrl("file::memory:", webDir)).toBe(
      "file::memory:"
    );
    expect(
      resolveMonorepoDatabaseUrl("file:test?mode=memory&cache=shared", webDir)
    ).toBe("file:test?mode=memory&cache=shared");
  });
});
