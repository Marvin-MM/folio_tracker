import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { iosStartupImages } from "@/lib/ios-startup-images";
import manifest from "@/app/manifest";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { buildWebApplicationJsonLd, getSiteUrl } from "@/lib/site-config";

describe("SEO & PWA configuration", () => {
  it("resolves canonical site URL cleanly across production and local environments", () => {
    expect(
      getSiteUrl({
        NODE_ENV: "production",
        NEXT_PUBLIC_SITE_URL: "https://folio.renult.xyz/extra",
      })
    ).toBe("https://folio.renult.xyz");

    expect(
      getSiteUrl({
        NODE_ENV: "production",
        BETTER_AUTH_URL: "https://folio.renult.xyz/",
      })
    ).toBe("https://folio.renult.xyz");

    expect(getSiteUrl({ NODE_ENV: "production" })).toBe(
      "https://folio.renult.xyz"
    );
    expect(getSiteUrl({ NODE_ENV: "development" })).toBe(
      "http://localhost:3000"
    );
  });

  it("blocks private app, API, and invite token routes in robots.txt and sitemap.xml", async () => {
    const robotsConfig = robots();
    const rules = Array.isArray(robotsConfig.rules)
      ? robotsConfig.rules[0]
      : robotsConfig.rules;

    expect(rules?.disallow).toEqual(
      expect.arrayContaining(["/app/", "/api/", "/invite/", "/offline", "/launch"])
    );
    expect(robotsConfig.sitemap).toMatch(/\/sitemap\.xml$/);

    const entries = await sitemap();
    const urls = entries.map((e) => e.url);
    expect(urls.some((u) => u.endsWith("/"))).toBe(true);
    expect(urls.some((u) => u.endsWith("/explore"))).toBe(true);
    expect(urls.some((u) => u.endsWith("/login"))).toBe(true);
    expect(urls.some((u) => u.includes("/app/"))).toBe(false);
    expect(urls.some((u) => u.includes("/invite/"))).toBe(false);
    expect(urls.some((u) => u.includes("/api/"))).toBe(false);
  });

  it("publishes complete PWA manifest with any+maskable icons, standalone mode, and shortcuts", () => {
    const m = manifest();
    expect(m.display).toBe("standalone");
    expect(m.id).toBe("/");
    expect(m.scope).toBe("/");
    expect(m.start_url).toBe("/launch");
    expect(m.background_color).toBe("#F9F8F6");
    expect(m.icons).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          src: "/icons/icon-192.png",
          sizes: "192x192",
          purpose: "any",
        }),
        expect.objectContaining({
          src: "/icons/icon-512.png",
          sizes: "512x512",
          purpose: "any",
        }),
        expect.objectContaining({
          src: "/icons/icon-512-maskable.png",
          sizes: "512x512",
          purpose: "maskable",
        }),
      ])
    );
    expect(m.shortcuts?.map((s) => s.url)).toEqual([
      "/app/today",
      "/app/habits",
      "/app/notes",
      "/app/reminders",
    ]);
  });

  it("builds valid schema.org WebApplication JSON-LD", () => {
    const schema = buildWebApplicationJsonLd("https://folio.renult.xyz");
    expect(schema["@context"]).toBe("https://schema.org");
    expect(schema["@type"]).toBe("WebApplication");
    expect(schema.url).toBe("https://folio.renult.xyz");
    expect(schema.featureList.length).toBeGreaterThanOrEqual(5);
  });

  it("ships an exact PNG for each iOS startup media query, in both orientations and themes", () => {
    const urls = new Set<string>();
    for (const { url, media } of iosStartupImages) {
      const width = Number(media.match(/device-width: (\d+)px/)?.[1]);
      const height = Number(media.match(/device-height: (\d+)px/)?.[1]);
      const dpr = Number(media.match(/device-pixel-ratio: (\d+)/)?.[1]);
      const portrait = media.includes("(orientation: portrait)");
      const raster = readFileSync(path.join("public", url));
      expect(raster.toString("ascii", 12, 16)).toBe("IHDR");
      expect(raster.readUInt32BE(16)).toBe((portrait ? width : height) * dpr);
      expect(raster.readUInt32BE(20)).toBe((portrait ? height : width) * dpr);
      expect(urls.has(url)).toBe(false);
      urls.add(url);
    }
    for (const theme of ["light", "dark"]) {
      expect(urls.has(`/splash/splash-${theme}-1179x2556.png`)).toBe(true);
      expect(urls.has(`/splash/splash-${theme}-2556x1179.png`)).toBe(true);
    }
  });

  it("ships exact PNG dimensions for all PWA app icons and trimmed light/dark brand logos", () => {
    const expectedAssets: ReadonlyArray<readonly [string, number, number]> = [
      ["icons/icon-192.png", 192, 192],
      ["icons/icon-512.png", 512, 512],
      ["icons/icon-512-maskable.png", 512, 512],
      ["icons/apple-touch-icon.png", 180, 180],
      ["logo/folio-wordmark-light.png", 656, 200],
      ["logo/folio-wordmark-dark.png", 656, 200],
      ["logo/folio-mark-light.png", 256, 256],
      ["logo/folio-mark-dark.png", 256, 256],
    ];
    for (const [relPath, w, h] of expectedAssets) {
      const raster = readFileSync(path.join("public", relPath));
      expect(raster.toString("ascii", 12, 16)).toBe("IHDR");
      expect(raster.readUInt32BE(16)).toBe(w);
      expect(raster.readUInt32BE(20)).toBe(h);
    }
  });
});
