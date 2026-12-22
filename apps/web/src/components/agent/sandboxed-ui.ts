import {
  SANDBOXED_UI_LIMITS,
  SandboxedUiPromptMessageSchema,
  SandboxedUiTelemetryMessageSchema,
  type SandboxedUiInput,
} from "@repo/contracts";

/**
 * Pillar 3 sandbox contract.
 *
 * - The iframe gets ONLY `allow-scripts`: no same-origin (opaque origin, no
 *   cookies/storage/DOM access to Folio), no top navigation, no forms, no popups.
 * - The document carries its own CSP: nothing may be fetched or connected to;
 *   images must be inline data URIs.
 * - The only message the host accepts is `{ type: "sendPrompt", text }` (≤300
 *   chars), and even that only surfaces a chip the user must click.
 */
export const SANDBOX_IFRAME_SANDBOX = "allow-scripts";

export const SANDBOX_CSP = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'",
  "img-src data:",
  "font-src data:",
  "connect-src 'none'",
  "media-src 'none'",
  "frame-src 'none'",
  "child-src 'none'",
  "worker-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/**
 * While a widget is still being written the host shows a preview of its markup.
 * Only the host's own bootstrap carries the nonce, so nothing the model wrote
 * can run yet: no inline scripts, no `onclick`, no `onerror`.
 */
export function buildPreviewCsp(nonce: string): string {
  return SANDBOX_CSP.replace("script-src 'unsafe-inline'", `script-src 'nonce-${nonce}'`);
}

/**
 * Theme variables exposed to widget CSS, mapped from Folio's Mira tokens.
 * `--muted` is a TEXT color here (models reach for it for secondary labels);
 * the muted background is `--surface`.
 */
export const SANDBOX_THEME_TOKENS = {
  "--bg": "--background",
  "--fg": "--foreground",
  "--card": "--card",
  "--surface": "--muted",
  "--border": "--border",
  "--muted": "--muted-foreground",
  "--muted-fg": "--muted-foreground",
  "--sage": "--accent-done",
  "--terracotta": "--accent-overdue",
  "--ochre": "--accent-reminder",
  "--cobalt": "--accent-collab",
} as const;

export type SandboxThemeVars = Partial<Record<keyof typeof SANDBOX_THEME_TOKENS, string>> & { scheme?: "light" | "dark" };

export const LIGHT_THEME: SandboxThemeVars = {
  "--bg": "#F9F8F6", "--fg": "#171614", "--card": "#FFFFFF", "--border": "#E6E4DF", "--surface": "#F2F0EC",
  "--muted": "#6E6B64", "--muted-fg": "#6E6B64", "--sage": "#2E7D5B", "--terracotta": "#C24136", "--ochre": "#B4690E", "--cobalt": "#3B5B8A",
  scheme: "light",
};

const SAFE_COLOR = /^(?:#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla|oklch|oklab|lab|lch)\([\d\s.,%/+-]+\))$/i;

export function sanitizeThemeVars(vars: SandboxThemeVars): SandboxThemeVars {
  const clean: SandboxThemeVars = { scheme: vars.scheme === "dark" ? "dark" : "light" };
  for (const key of Object.keys(SANDBOX_THEME_TOKENS) as Array<keyof typeof SANDBOX_THEME_TOKENS>) {
    const value = vars[key]?.trim();
    clean[key] = value && SAFE_COLOR.test(value) ? value : LIGHT_THEME[key];
  }
  return clean;
}

/** Reads the live Folio theme from the host document. */
export function readHostThemeVars(doc: Document = document): SandboxThemeVars {
  const styles = getComputedStyle(doc.documentElement);
  const vars: SandboxThemeVars = { scheme: doc.documentElement.classList.contains("dark") ? "dark" : "light" };
  for (const [key, token] of Object.entries(SANDBOX_THEME_TOKENS) as Array<[keyof typeof SANDBOX_THEME_TOKENS, string]>) {
    vars[key] = styles.getPropertyValue(token).trim();
  }
  return sanitizeThemeVars(vars);
}

function themeCss(vars: SandboxThemeVars): string {
  const clean = sanitizeThemeVars(vars);
  const decls = (Object.keys(SANDBOX_THEME_TOKENS) as Array<keyof typeof SANDBOX_THEME_TOKENS>)
    .map((key) => `${key}:${clean[key]};`).join("");
  return `:root{${decls}color-scheme:${clean.scheme};}`;
}

/** Keeps author code inside its element: a literal closing tag would end the block early. */
function escapeRawText(code: string, tag: "script" | "style"): string {
  return code.replace(new RegExp(`</(${tag})`, "gi"), "<\\/$1");
}

const BASE_CSS = `*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;padding:0;background:var(--card);color:var(--fg);font:13px/1.45 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
body{padding:12px;overflow-x:hidden}
button,input,select,textarea{font:inherit;color:inherit}
button{cursor:pointer;border:1px solid var(--border);background:var(--bg);border-radius:6px;padding:4px 10px}
button:focus-visible,input:focus-visible,select:focus-visible{outline:2px solid var(--cobalt);outline-offset:1px}
input,select,textarea{border:1px solid var(--border);background:var(--bg);border-radius:6px;padding:4px 6px}
input[type=range]{accent-color:var(--sage);padding:0}
.panda-error{color:var(--terracotta)}`;

/** Preview frames also accept markup updates; scripts inside them stay inert under the nonce policy. */
const PREVIEW_HANDLER = `
  if(d.type==="panda:preview"){if(typeof d.html!=="string"||typeof d.css!=="string"||d.html.length>${SANDBOXED_UI_LIMITS.html}||d.css.length>${SANDBOXED_UI_LIMITS.css})return;
    document.getElementById("panda-style").textContent=d.css;document.getElementById("panda-root").innerHTML=d.html;schedule();return;}`;

/**
 * Runs before widget code: captures the bridge, reports size and errors, applies
 * theme updates from the host. Widget code only ever sees `sendPrompt(text)`.
 */
function bootstrapScript(hostOrigin: string, preview = false): string {
  const target = JSON.stringify(hostOrigin);
  const limit = SANDBOXED_UI_LIMITS.promptText;
  return `(function(){"use strict";
var host=window.parent,target=${target},post=function(m){try{host.postMessage(m,target)}catch(e){}};
var lastH=0,raf=0;function measure(){raf=0;var b=document.body;if(!b)return;var cs=getComputedStyle(b),h=Math.ceil(Math.max(b.getBoundingClientRect().height,b.scrollHeight)+(parseFloat(cs.marginTop)||0)+(parseFloat(cs.marginBottom)||0));if(Math.abs(h-lastH)>1){lastH=h;post({type:"panda:resize",height:h})}}
function schedule(){if(!raf)raf=requestAnimationFrame(measure)}
function observe(){if(typeof ResizeObserver==="function"&&document.body){new ResizeObserver(schedule).observe(document.body)}schedule()}
if(document.body)observe();else document.addEventListener("DOMContentLoaded",observe);
window.addEventListener("load",schedule);
function report(e){var m=e&&e.message?e.message:String(e);post({type:"panda:error",message:String(m).slice(0,200)})}
window.addEventListener("error",function(ev){report(ev.error||ev.message)});
window.addEventListener("unhandledrejection",function(ev){report(ev.reason)});
var lastSent=0;
Object.defineProperty(window,"sendPrompt",{configurable:false,writable:false,value:function(text){
  var ua=navigator.userActivation;if(ua&&!ua.isActive)return false;
  var now=Date.now();if(now-lastSent<1500)return false;lastSent=now;
  var t=String(text==null?"":text).trim().slice(0,${limit});if(!t)return false;
  post({type:"sendPrompt",text:t});return true;}});
Object.defineProperty(window,"__pandaReport",{configurable:false,writable:false,value:report});
window.addEventListener("message",function(ev){if(ev.source!==host)return;var d=ev.data;
  if(!d)return;${preview ? PREVIEW_HANDLER : ""}
  if(d.type!=="panda:theme"||typeof d.css!=="string"||d.css.length>2000)return;
  var el=document.getElementById("panda-theme");if(el)el.textContent=d.css;});
${preview ? 'post({type:"panda:ready"});' : ""}})();`;
}

export function buildThemeUpdate(vars: SandboxThemeVars): { type: "panda:theme"; css: string } {
  return { type: "panda:theme", css: themeCss(vars) };
}

export function buildPreviewUpdate(widget: { readonly html: string; readonly css: string }): { type: "panda:preview"; html: string; css: string } {
  return { type: "panda:preview", html: widget.html, css: widget.css };
}

/** An empty, script-free stage that the host fills with markup while the widget is being written. */
export function buildPreviewSrcDoc(options: { readonly theme?: SandboxThemeVars; readonly hostOrigin: string; readonly nonce: string }): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${buildPreviewCsp(options.nonce)}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Preview</title>
<style id="panda-theme">${themeCss(options.theme ?? LIGHT_THEME)}</style>
<style>${BASE_CSS}</style>
<style id="panda-style"></style>
</head><body><div id="panda-root"></div>
<script nonce="${options.nonce}">${bootstrapScript(options.hostOrigin, true)}</script>
</body></html>`;
}

export function buildSandboxedSrcDoc(
  widget: Pick<SandboxedUiInput, "title" | "css" | "html" | "jsFunctions" | "jsExpressions">,
  options: { readonly theme?: SandboxThemeVars; readonly hostOrigin: string },
): string {
  const expressions = widget.jsExpressions
    .map((expression) => `try{\n${expression}\n}catch(e){__pandaReport(e)}`)
    .join("\n");
  const title = widget.title.replace(/[<>&"]/g, "");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${SANDBOX_CSP}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title>
<style id="panda-theme">${themeCss(options.theme ?? LIGHT_THEME)}</style>
<style>${BASE_CSS}</style>
<style>${escapeRawText(widget.css, "style")}</style>
<script>${bootstrapScript(options.hostOrigin)}</script>
</head><body><div id="panda-root">${widget.html}</div>
<script>${escapeRawText(widget.jsFunctions, "script")}
${escapeRawText(expressions, "script")}</script>
</body></html>`;
}

export type SandboxMessage =
  | { readonly kind: "prompt"; readonly text: string }
  | { readonly kind: "ready" }
  | { readonly kind: "resize"; readonly height: number }
  | { readonly kind: "error"; readonly message: string };

/** Zod-validated bridge: anything that is not one of these exact shapes is dropped. */
export function parseSandboxMessage(data: unknown): SandboxMessage | null {
  const prompt = SandboxedUiPromptMessageSchema.safeParse(data);
  if (prompt.success) return { kind: "prompt", text: prompt.data.text };
  const telemetry = SandboxedUiTelemetryMessageSchema.safeParse(data);
  if (!telemetry.success) return null;
  if (telemetry.data.type === "panda:ready") return { kind: "ready" };
  return telemetry.data.type === "panda:resize"
    ? { kind: "resize", height: telemetry.data.height }
    : { kind: "error", message: telemetry.data.message };
}

export function clampWidgetHeight(height: number): number {
  return Math.round(Math.min(SANDBOXED_UI_LIMITS.maxHeight, Math.max(SANDBOXED_UI_LIMITS.minHeight, height)));
}
