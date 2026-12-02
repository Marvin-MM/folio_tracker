import { lookup } from "node:dns/promises";
import type { PromptGuardPort } from "../../../application/ports/outbound/prompt-guard-port";
import type { WebResearchPort } from "../../../application/ports/outbound/web-research-port";
import type {
  ExtractedWebDocument,
  WebResearchResult,
  WebSearchHit,
} from "../../../domain/entities/research";
import { SsrfBlockedError } from "../../../domain/errors/agent-errors";
import {
  extractReadableText,
  isBlockedIpAddress,
  MAX_EXTRACTED_PAGE_CHARS,
  MAX_RESEARCH_FETCH_BYTES,
  MAX_RESEARCH_REDIRECTS,
  RESEARCH_FETCH_TIMEOUT_MS,
  validateResearchUrl,
} from "../../../domain/policies/ssrf-policy";

export type DnsLookupFn = (
  hostname: string
) => Promise<ReadonlyArray<{ address: string }>>;

export interface SearxngWebResearchConfig {
  readonly promptGuard: PromptGuardPort;
  readonly searxngBaseUrl?: string;
  readonly fetchFn?: typeof fetch;
  readonly dnsLookup?: DnsLookupFn;
  readonly fetchTimeoutMs?: number;
  readonly maxFetchBytes?: number;
  readonly maxExtractedChars?: number;
}

interface SearxngJsonResponse {
  results?: Array<{
    title?: string;
    url?: string;
    content?: string;
    engine?: string;
  }>;
}

async function readBoundedText(
  response: Response,
  maxBytes: number
): Promise<{ text: string; bytesRead: number }> {
  const contentLengthHeader = response.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number.parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declared) && declared > maxBytes * 4) {
      // Avoid downloading multi-megabyte media payloads when server declares huge length
      await response.body?.cancel().catch(() => {});
      throw new Error(
        `Response size (${declared} bytes) exceeds research ceiling.`
      );
    }
  }

  if (!response.body) {
    const raw = await response.text();
    const sliced = raw.slice(0, maxBytes);
    return { text: sliced, bytesRead: Buffer.byteLength(sliced, "utf8") };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;

      const remaining = maxBytes - totalBytes;
      if (value.byteLength >= remaining) {
        chunks.push(value.subarray(0, remaining));
        totalBytes += remaining;
        await reader.cancel().catch(() => {});
        break;
      }

      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const merged = Buffer.concat(chunks);
  return {
    text: merged.toString("utf8"),
    bytesRead: totalBytes,
  };
}

export class SearxngWebResearchAdapter implements WebResearchPort {
  private readonly promptGuard: PromptGuardPort;
  private readonly searxngBaseUrl: string;
  private readonly fetchFn: typeof fetch;
  private readonly dnsLookup: DnsLookupFn;
  private readonly fetchTimeoutMs: number;
  private readonly maxFetchBytes: number;
  private readonly maxExtractedChars: number;

  constructor(config: SearxngWebResearchConfig) {
    this.promptGuard = config.promptGuard;
    this.searxngBaseUrl = (
      config.searxngBaseUrl ??
      process.env.SEARXNG_BASE_URL ??
      "http://searxng:8080"
    )
      .trim()
      .replace(/\/+$/, "");
    this.fetchFn = config.fetchFn ?? globalThis.fetch;
    this.dnsLookup =
      config.dnsLookup ??
      (async (hostname: string) => lookup(hostname, { all: true }));
    this.fetchTimeoutMs = config.fetchTimeoutMs ?? RESEARCH_FETCH_TIMEOUT_MS;
    this.maxFetchBytes = config.maxFetchBytes ?? MAX_RESEARCH_FETCH_BYTES;
    this.maxExtractedChars =
      config.maxExtractedChars ?? MAX_EXTRACTED_PAGE_CHARS;
  }

  private async assertSafeResolvedUrl(rawUrl: string): Promise<URL> {
    const parsed = validateResearchUrl(rawUrl);
    const hostname = parsed.hostname.replace(/^\[|\]$/g, "");

    let records: ReadonlyArray<{ address: string }>;
    try {
      records = await this.dnsLookup(hostname);
    } catch {
      throw new SsrfBlockedError(
        rawUrl,
        `DNS resolution failed for "${hostname}".`
      );
    }

    if (!records || records.length === 0) {
      throw new SsrfBlockedError(
        rawUrl,
        `DNS resolution returned no records for "${hostname}".`
      );
    }

    for (const record of records) {
      if (isBlockedIpAddress(record.address)) {
        throw new SsrfBlockedError(
          rawUrl,
          `Hostname "${hostname}" resolved to blocked address "${record.address}".`
        );
      }
    }

    return parsed;
  }

  async search(
    query: string,
    options: { maxResults?: number; abortSignal?: AbortSignal } = {}
  ): Promise<WebSearchHit[]> {
    const maxResults = Math.min(Math.max(options.maxResults ?? 3, 1), 8);
    const searchUrl = new URL(`${this.searxngBaseUrl}/search`);
    searchUrl.searchParams.set("q", query.trim());
    searchUrl.searchParams.set("format", "json");
    searchUrl.searchParams.set("language", "en");

    const timeoutSignal = AbortSignal.timeout(this.fetchTimeoutMs);
    const signal = options.abortSignal
      ? AbortSignal.any([options.abortSignal, timeoutSignal])
      : timeoutSignal;

    const response = await this.fetchFn(searchUrl.toString(), {
      method: "GET",
      headers: {
        accept: "application/json",
        "user-agent": "FolioResearchBot/1.0 (+internal-searxng)",
      },
      signal,
    });

    if (!response.ok) {
      throw new Error(`SearXNG search failed with HTTP ${response.status}.`);
    }

    const payload = (await response.json()) as SearxngJsonResponse;
    const hits: WebSearchHit[] = [];

    for (const item of payload.results ?? []) {
      if (!item.url) continue;
      try {
        validateResearchUrl(item.url);
      } catch {
        continue;
      }

      hits.push({
        title: (item.title ?? "").trim().slice(0, 180),
        url: item.url.trim(),
        snippet: (item.content ?? "").trim().slice(0, 400),
        engine: (item.engine ?? "searxng").trim(),
      });

      if (hits.length >= maxResults) break;
    }

    return hits;
  }

  async fetchAndExtract(
    url: string,
    abortSignal?: AbortSignal
  ): Promise<ExtractedWebDocument> {
    let currentUrl = await this.assertSafeResolvedUrl(url);
    let response: Response | null = null;

    const timeoutSignal = AbortSignal.timeout(this.fetchTimeoutMs);
    const signal = abortSignal
      ? AbortSignal.any([abortSignal, timeoutSignal])
      : timeoutSignal;

    for (let hop = 0; hop <= MAX_RESEARCH_REDIRECTS; hop += 1) {
      response = await this.fetchFn(currentUrl.toString(), {
        method: "GET",
        redirect: "manual",
        headers: {
          accept: "text/html,text/plain,application/xhtml+xml;q=0.9,*/*;q=0.1",
          "user-agent": "FolioResearchBot/1.0",
        },
        signal,
      });

      if (
        response.status >= 300 &&
        response.status < 400 &&
        response.headers.get("location")
      ) {
        await response.body?.cancel().catch(() => {});
        if (hop === MAX_RESEARCH_REDIRECTS) {
          throw new SsrfBlockedError(
            currentUrl.toString(),
            "Too many HTTP redirects."
          );
        }
        const nextUrl = new URL(
          response.headers.get("location")!,
          currentUrl.toString()
        ).toString();
        currentUrl = await this.assertSafeResolvedUrl(nextUrl);
        continue;
      }

      break;
    }

    if (!response || !response.ok) {
      throw new Error(
        `Failed to fetch "${currentUrl.toString()}" (HTTP ${response?.status ?? 0}).`
      );
    }

    const { text: rawBody, bytesRead } = await readBoundedText(
      response,
      this.maxFetchBytes
    );
    const extracted = extractReadableText(rawBody, this.maxExtractedChars);
    const verdict = await this.promptGuard.screenUntrustedText(
      extracted.text,
      currentUrl.hostname,
      abortSignal
    );

    return {
      url,
      finalUrl: currentUrl.toString(),
      title: extracted.title || currentUrl.hostname,
      bytesFetched: bytesRead,
      safeExcerpt: verdict.safeContent,
      guardStatus: verdict.status,
      quarantined: verdict.quarantined,
    };
  }

  async researchQuery(
    query: string,
    options: { maxResults?: number; abortSignal?: AbortSignal } = {}
  ): Promise<WebResearchResult> {
    const hits = await this.search(query, options);
    const settled = await Promise.allSettled(
      hits.map((hit) => this.fetchAndExtract(hit.url, options.abortSignal))
    );

    const documents: ExtractedWebDocument[] = [];
    for (const entry of settled) {
      if (entry.status === "fulfilled") {
        documents.push(entry.value);
      }
    }

    const quarantinedCount = documents.filter((d) => d.quarantined).length;

    return {
      query,
      hits,
      documents,
      quarantinedCount,
    };
  }
}
