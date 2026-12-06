import { FOLIO_MARK_PATH } from "./brand-mark-path";
import { APP_NAME, DEFAULT_AUTHENTICATED_PATH } from "./constants";

// These two public documents must paint and work with no React, fonts, or
// other network requests. The worker never saves a user's workspace HTML.
export function pwaDocumentHtml(kind: "launch" | "offline") {
  const launching = kind === "launch";
  const title = launching ? APP_NAME : "Unable to connect";
  const body = launching
    ? `<p role="status">Opening Folio…</p><noscript><a href="${DEFAULT_AUTHENTICATED_PATH}">Open inbox</a></noscript>`
    : `<p id="status" role="status">Check your connection and try again.</p><a id="retry" href="${DEFAULT_AUTHENTICATED_PATH}">Retry connection</a>`;
  const script = launching
    ? `requestAnimationFrame(() => requestAnimationFrame(() => location.replace("${DEFAULT_AUTHENTICATED_PATH}")));`
    : `const retry = document.getElementById("retry");
      const status = document.getElementById("status");
      const originalStatus = status.textContent;
      const originalUrl = location.href;
      if (location.pathname !== "/offline") retry.href = originalUrl;
      let pending = false;
      let recoveryTimer;
      function resetRetry() {
        clearTimeout(recoveryTimer);
        if (!pending) return;
        if (location.pathname === "/offline" && location.search === "?retry" && location.href !== originalUrl) {
          try { history.replaceState(history.state, "", originalUrl); } catch {}
        }
        pending = false;
        status.textContent = originalStatus;
        retry.removeAttribute("aria-disabled");
      }
      addEventListener("pagehide", () => clearTimeout(recoveryTimer));
      addEventListener("pageshow", event => { if (event.persisted) resetRetry(); });
      retry.addEventListener("click", event => {
        event.preventDefault();
        if (pending) return;
        pending = true;
        retry.setAttribute("aria-disabled", "true");
        status.textContent = "Retrying connection…";
        const target = retry.href;
        // Stop can leave this document alive without firing pageshow. Allow the
        // worker's 30-second retry to finish, then release the link if still here.
        recoveryTimer = setTimeout(resetRetry, 32_000);
        try {
          history.replaceState(history.state, "", "/offline?retry");
        } catch {
          // Replacing the current URL with its own fragment only scrolls.
          if (location.href === target) {
            location.reload();
            return;
          }
        }
        location.replace(target);
      });`;

  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="referrer" content="same-origin"><meta name="robots" content="noindex,nofollow"><meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#F9F8F6" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#111110" media="(prefers-color-scheme: dark)">
<title>${title}</title>
<style>
  :root{color-scheme:light dark;--bg:#F9F8F6;--fg:#171614;--mark-bg:#171614;--mark-fg:#F9F8F6}
  @media(prefers-color-scheme:dark){:root{--bg:#111110;--fg:#F2F1EE;--mark-bg:#22221F;--mark-fg:#F2F1EE}}
  body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;background:var(--bg);color:var(--fg);font:1rem system-ui,sans-serif;text-align:center}
  main{padding:24px} .mark{display:inline-grid;place-items:center;width:56px;height:56px;margin:0 auto;color:var(--fg)} .mark svg{width:56px;height:56px;display:block}
  h1{font-size:1.15rem;margin:16px 0 4px} p{margin:0;font-size:.875rem}
  a[aria-disabled]{cursor:wait} a{display:inline-block;margin-top:12px;padding:12px;color:inherit}
</style>
</head><body><main><span class="mark" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path fill="currentColor" fill-rule="evenodd" d="${FOLIO_MARK_PATH}"/></svg></span><h1>${title}</h1>${body}</main><script>${script}</script></body></html>`;
}

export function pwaDocument(kind: "launch" | "offline") {
  return new Response(pwaDocumentHtml(kind), {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=0, must-revalidate",
    },
  });
}
