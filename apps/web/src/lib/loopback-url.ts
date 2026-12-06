export function isLoopbackHost(hostname: string) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

export function parseHttpOrigin(value: string | undefined): URL | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:" ||
      url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    return url;
  } catch {
    return null;
  }
}

export function getCanonicalLoopbackUrl(requestUrl: string, host: string | null, configuredOrigin?: string): URL | null {
  const incoming = new URL(requestUrl);
  const browser = host ? parseHttpOrigin(`${incoming.protocol}//${host}`) : incoming;
  const canonical = parseHttpOrigin(configuredOrigin ?? "http://localhost:3000");
  if (!browser || !canonical || !isLoopbackHost(browser.hostname) || !isLoopbackHost(canonical.hostname) ||
      browser.origin === canonical.origin) return null;

  canonical.pathname = incoming.pathname;
  canonical.search = incoming.search;
  return canonical;
}
