import type { SandboxedUiInput } from "./analytics";

/**
 * Static screening for Pillar 3 generated widgets. The iframe sandbox + CSP is
 * the real security boundary (no same-origin, no network, no navigation); this
 * screen rejects code that could only be trying to cross it, so the widget is
 * refused early with a clear reason instead of silently failing inside the
 * sandbox. Shared by the agent API (tool execute) and the web renderer.
 */
interface SourceRule {
  readonly name: string;
  readonly pattern: RegExp;
}

const MARKUP_RULES: readonly SourceRule[] = [
  { name: "external_script", pattern: /<script\b[^>]*\bsrc\s*=/i },
  { name: "embedded_frame", pattern: /<(?:iframe|frame|frameset|object|embed|portal|applet)\b/i },
  { name: "form_submission", pattern: /<form\b|\bformaction\s*=/i },
  { name: "document_head_override", pattern: /<(?:meta|base|link)\b/i },
  { name: "external_url", pattern: /\b(?:src|href|action|poster|srcset|background|xlink:href)\s*=\s*["']?\s*(?:https?:|\/\/|ftp:|ws:|wss:|file:|blob:|javascript:)/i },
  { name: "css_external_resource", pattern: /@import\b|url\(\s*["']?\s*(?:https?:|\/\/|ftp:|blob:|file:)/i },
];

const SCRIPT_RULES: readonly SourceRule[] = [
  { name: "network_request", pattern: /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|RTCPeerConnection|WebTransport)\b|\bsendBeacon\b/ },
  { name: "dynamic_import", pattern: /\bimport\s*\(|\bimportScripts\b|\bnew\s+Worker\b|\bSharedWorker\b|\bserviceWorker\b/ },
  { name: "dynamic_code", pattern: /\beval\s*\(|\bnew\s+Function\b|\bFunction\s*\(\s*["'`]|\bset(?:Timeout|Interval)\s*\(\s*["'`]/ },
  { name: "navigation", pattern: /\bwindow\.open\b|\bdocument\.location\b|\bhistory\.(?:pushState|replaceState)\b|(?<!(?:let|const|var)\s+|[\w$.])location\s*(?:\.\s*(?:href|assign|replace|reload)\b|=(?!=))|\b(?:window|self|globalThis)\.location\b/ },
  { name: "frame_escape", pattern: /\b(?:window\.)?(?:top|parent|opener|frameElement)\s*[.[]/ },
  { name: "raw_post_message", pattern: /\bpostMessage\s*\(/ },
  { name: "storage_access", pattern: /\b(?:document\.cookie|localStorage|sessionStorage|indexedDB|caches)\b/ },
  { name: "device_access", pattern: /\bnavigator\s*\.\s*(?:geolocation|mediaDevices|clipboard|credentials|usb|bluetooth|serial|hid)\b/ },
];

/** Image sources are limited to inline data URIs (matching `img-src data:`). */
const EXTERNAL_HOST_IN_STRING = /["'`]\s*(?:https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}/i;

export function findSandboxedUiViolations(input: Pick<SandboxedUiInput, "html" | "css" | "jsFunctions" | "jsExpressions">): string[] {
  const violations = new Set<string>();
  const markup = `${input.html}\n<style>${input.css}</style>`;
  const scripts = [input.jsFunctions, ...input.jsExpressions].join("\n;\n");
  for (const rule of MARKUP_RULES) if (rule.pattern.test(markup)) violations.add(rule.name);
  // Inline <script> blocks and on* handlers inside the markup are scripts too.
  const inlineScripts = [
    ...[...input.html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((match) => match[1] ?? ""),
    ...[...input.html.matchAll(/\son[a-z]+\s*=\s*("([^"]*)"|'([^']*)')/gi)].map((match) => match[2] ?? match[3] ?? ""),
  ].join("\n;\n");
  for (const rule of SCRIPT_RULES) {
    if (rule.pattern.test(scripts) || rule.pattern.test(inlineScripts)) violations.add(rule.name);
  }
  if (EXTERNAL_HOST_IN_STRING.test(scripts) || EXTERNAL_HOST_IN_STRING.test(inlineScripts)) violations.add("external_url");
  return [...violations];
}

const VIOLATION_LABELS: Readonly<Record<string, string>> = {
  external_script: "load outside scripts",
  embedded_frame: "embed other pages",
  form_submission: "submit forms",
  document_head_override: "change page security headers",
  external_url: "reach outside websites",
  css_external_resource: "load outside styles or images",
  network_request: "make network requests",
  dynamic_import: "load extra code",
  dynamic_code: "build code at runtime",
  navigation: "navigate the page",
  frame_escape: "reach outside its sandbox",
  raw_post_message: "message the app directly (use sendPrompt instead)",
  storage_access: "read browser storage",
  device_access: "use device features",
};

export function describeSandboxedUiViolations(violations: readonly string[]): string {
  return violations.map((name) => VIOLATION_LABELS[name] ?? name).join(", ");
}
