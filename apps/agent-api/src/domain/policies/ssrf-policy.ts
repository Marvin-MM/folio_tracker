import { SsrfBlockedError } from "../errors/agent-errors";

export const MAX_EXTRACTED_PAGE_CHARS = 3_500;
export const MAX_RESEARCH_FETCH_BYTES = 512 * 1024;
export const RESEARCH_FETCH_TIMEOUT_MS = 5_000;
export const MAX_RESEARCH_REDIRECTS = 3;

const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);
const ALLOWED_PORTS = new Set(["", "80", "443"]);

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim());
  if (!match) return null;
  const octets = [
    Number(match[1]),
    Number(match[2]),
    Number(match[3]),
    Number(match[4]),
  ] as const;
  if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
    return null;
  }
  return [octets[0], octets[1], octets[2], octets[3]];
}

function isBlockedIpv4Octets(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  // 0.0.0.0/8 ("this network")
  if (a === 0) return true;
  // 10.0.0.0/8 (RFC1918)
  if (a === 10) return true;
  // 100.64.0.0/10 (Carrier-Grade NAT RFC6598)
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 (Loopback)
  if (a === 127) return true;
  // 169.254.0.0/16 (Link-Local & Cloud Metadata 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 (RFC1918)
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.0.0.0/24 & 192.0.2.0/24 & 192.168.0.0/16
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (octets[2] === 0 || octets[2] === 2)) return true;
  // 198.18.0.0/15 (Benchmarking)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 224.0.0.0/4 (Multicast) and 240.0.0.0/4 (Reserved + 255.255.255.255 broadcast)
  if (a >= 224) return true;
  return false;
}

function expandIpv6Hex(raw: string): number[] | null {
  const stripped = raw.trim().toLowerCase().replace(/^\[|\]$/g, "");
  const withoutZone = stripped.split("%")[0] ?? stripped;

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1 or ::ffff:7f00:1
  const ipv4MappedMatch = /^(.*):(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(
    withoutZone
  );
  let normalized = withoutZone;
  if (ipv4MappedMatch) {
    const octets = parseIpv4Octets(ipv4MappedMatch[2]!);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${ipv4MappedMatch[1]}:${hi}:${lo}`;
  }

  const doubleColonParts = normalized.split("::");
  if (doubleColonParts.length > 2) return null;

  const left =
    doubleColonParts[0] && doubleColonParts[0].length > 0
      ? doubleColonParts[0].split(":")
      : [];
  const right =
    doubleColonParts.length === 2 &&
    doubleColonParts[1] &&
    doubleColonParts[1].length > 0
      ? doubleColonParts[1].split(":")
      : [];

  if (doubleColonParts.length === 1 && left.length !== 8) {
    return null;
  }

  const missing = 8 - (left.length + right.length);
  if (missing < 0 || (doubleColonParts.length === 2 && missing === 0)) return null;

  const fullParts = [
    ...left,
    ...Array.from({ length: missing }, () => "0"),
    ...right,
  ];
  if (fullParts.length !== 8) return null;

  const groups: number[] = [];
  for (const part of fullParts) {
    if (!/^[0-9a-f]{1,4}$/.test(part)) return null;
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

/**
 * Pure SSRF IP classifier blocking loopback, RFC1918 private, link-local,
 * cloud metadata, CGNAT, multicast, reserved, ULA IPv6, and IPv4-mapped IPv6.
 */
export function isBlockedIpAddress(ip: string): boolean {
  const trimmed = ip.trim().replace(/^\[|\]$/g, "");
  if (!trimmed) return true;

  const ipv4 = parseIpv4Octets(trimmed);
  if (ipv4) {
    return isBlockedIpv4Octets(ipv4);
  }

  if (trimmed.includes(":")) {
    const groups = expandIpv6Hex(trimmed);
    if (!groups) return true;

    const allZero = groups.every((g) => g === 0);
    if (allZero) return true;

    // ::1 loopback
    const isLoopback =
      groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1;
    if (isLoopback) return true;

    // ::ffff:0:0/96 IPv4-mapped IPv6
    const isIpv4Mapped =
      groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
    if (isIpv4Mapped) {
      const a = (groups[6]! >> 8) & 0xff;
      const b = groups[6]! & 0xff;
      const c = (groups[7]! >> 8) & 0xff;
      const d = groups[7]! & 0xff;
      return isBlockedIpv4Octets([a, b, c, d]);
    }

    // Ordinary public IPv6 unicast only. Transition prefixes can translate to a different destination.
    const [prefix, second] = groups;
    return (prefix! & 0xe000) !== 0x2000 || prefix === 0x2002 ||
      (prefix === 0x2001 && (second === 0 || second === 0x0db8));
  }

  // Reject unparseable / numeric-integer obfuscated IPs (e.g. 2130706433 or 0x7f000001)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(trimmed)) {
    return true;
  }

  return false;
}

export function validateResearchUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new SsrfBlockedError(rawUrl, "Malformed URL.");
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new SsrfBlockedError(
      rawUrl,
      `Disallowed protocol "${parsed.protocol}". Only http/https are permitted.`
    );
  }

  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError(rawUrl, "Embedded URL credentials are forbidden.");
  }

  if (!ALLOWED_PORTS.has(parsed.port)) {
    throw new SsrfBlockedError(
      rawUrl,
      `Disallowed non-standard port "${parsed.port}".`
    );
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) {
    throw new SsrfBlockedError(rawUrl, "Missing hostname.");
  }

  if (
    BLOCKED_HOSTNAMES.has(host) ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa")
  ) {
    throw new SsrfBlockedError(rawUrl, `Blocked internal hostname "${host}".`);
  }

  // Catch literal IPv4, IPv6, hex/decimal IP obfuscations
  const looksLikeIpLiteral =
    parseIpv4Octets(host) !== null ||
    host.includes(":") ||
    /^(?:0x[0-9a-f]+|0[0-7]+|\d+)$/i.test(host) ||
    /^[\d.]+$/.test(host);

  if (looksLikeIpLiteral && isBlockedIpAddress(host)) {
    throw new SsrfBlockedError(rawUrl, `Blocked private or reserved IP "${host}".`);
  }

  return parsed;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, num: string) => {
      const code = Number.parseInt(num, 10);
      return Number.isFinite(code) && code >= 32 && code <= 126
        ? String.fromCharCode(code)
        : " ";
    });
}

/**
 * Strips script/style/navigation boilerplate from HTML and caps readable text cleanly.
 */
export function extractReadableText(
  html: string,
  maxChars: number = MAX_EXTRACTED_PAGE_CHARS
): { title: string; text: string } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const title = decodeHtmlEntities(titleMatch?.[1] ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);

  const withoutBoilerplate = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|iframe|canvas|template)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(nav|header|footer|aside|form)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|blockquote|br)\s*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");

  const cleaned = decodeHtmlEntities(withoutBoilerplate)
    .replace(/[ \t\r\f\v]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();

  const text =
    cleaned.length <= maxChars
      ? cleaned
      : `${cleaned.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;

  return { title, text };
}
