import {
  SANDBOXED_UI_LIMITS,
  SandboxedUiInputSchema,
  VISUAL_TONES,
  WorkspaceVisualBlockSchema,
  describeSandboxedUiViolations,
  findSandboxedUiViolations,
  type StreamedSandboxedUi,
  type StreamedVisualReport,
  type WorkspaceVisualBlock,
} from "@repo/contracts";
import { scrubInternalJargon } from "./response-language-policy";
import { normalizeEvidenceLabel, type TurnEvidence } from "./turn-evidence";

/**
 * Streamed UI.
 *
 * Panda writes visuals and widgets inside its Markdown reply as fenced blocks,
 * because reply text streams token by token on every provider Folio routes to,
 * while tool arguments usually arrive in one lump at the end:
 *
 *   ```visual Habit consistency          ```widget Pace calculator
 *   {"type":"kpi_strip","items":[…]}     <style>…</style>
 *   {"type":"bar_chart", …}              <label>…</label><script>…</script>
 *   ```                                  ```
 *
 * This module turns those fences into typed message parts on the server. The
 * browser never receives raw fence text: it gets `data-visual-report` and
 * `data-sandboxed-ui` parts that are re-sent under the same id as they grow.
 * Only complete, schema-valid values are ever sent, and the same gates apply
 * as for any other workspace fact (verified read first, no generated code after
 * outside content, static screening of widget code).
 */

type FenceKind = "visual" | "widget";

const FENCE_OPEN = /```[ \t]*([^\n`]*)\n/;
const FENCE_LABEL = /^(?:panda-)?(visual|widget)\b[ \t]*(.*)$/i;
/** Plain language tags carry no title when a model labels a visual `json` or a widget `html`. */
const LANGUAGE_TAG = /^(?:html?|xml|svg|jsx?|tsx?|javascript|typescript|json[c5]?|css|text|txt|plaintext|markdown|md)$/i;
const DEFAULT_TITLES: Record<FenceKind, string> = { visual: "Summary", widget: "Interactive view" };
const DEFAULT_WIDGET_HEIGHT = 320;

export const VISUAL_NOT_VERIFIED_MESSAGE = "I left a chart out because I hadn't read the live numbers for it yet. Ask me for it again and I'll read them first.";
export const VISUAL_INVALID_MESSAGE = "I couldn't draw that chart from the data I have.";
const WIDGET_NOT_VERIFIED_MESSAGE = "This view was not built because I hadn't read your workspace numbers yet. Ask me again and I'll read them first.";
const WIDGET_UNTRUSTED_MESSAGE = "Interactive views are turned off after reading shared or outside content. Ask for a chart or a table instead.";
const WIDGET_CUT_OFF_MESSAGE = "This view was cut off before it finished. Ask me to build it again.";
const WIDGET_INVALID_MESSAGE = "This view could not be built. Ask me to try a simpler version.";

type SplitEvent =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "fence"; readonly kind: FenceKind; readonly title: string; readonly body: string; readonly state: "open" | "closed" | "truncated" };

/** Which kinds of UI this turn asked for; only those are recognised without an explicit label. */
export interface ExpectedUi {
  readonly visual?: boolean;
  readonly widget?: boolean;
}

const WIDGET_START = /^<(?:!doctype\b|(?:style|section|div|main|label|article|form|html|body|fieldset|figure|h[1-6]|p|button)[\s>])/i;
const VISUAL_START = /^(?:\[\s*)?\{\s*"(?:type|title|kind|blocks)"\s*:/;

/**
 * Models sometimes drop the label and open with just a title. The content still
 * says what it is: visual blocks are JSON with a `type`, widgets start with markup.
 */
function recogniseBody(body: string, expected: ExpectedUi): FenceKind | "code" | "undecided" {
  const start = body.trimStart();
  if (!start) return "undecided";
  if (start[0] === "<" && expected.widget) return WIDGET_START.test(start) ? "widget" : start.length < 12 ? "undecided" : "code";
  if ((start[0] === "{" || start[0] === "[") && expected.visual) return VISUAL_START.test(start) ? "visual" : start.length < 32 ? "undecided" : "code";
  return "code";
}

/** Splits a growing reply into prose and UI fences without ever releasing part of a fence as prose. */
class FenceSplitter {
  private buffer = "";
  private fence: { kind: FenceKind; title: string; body: string } | null = null;
  /** Prose after a fence starts a new text part, so its leading blank lines are dropped. */
  private afterFence = false;
  /** Inside an ordinary code block, where the next ``` closes rather than opens. */
  private inCode = false;

  constructor(private readonly expected: ExpectedUi = {}) {}

  push(delta: string): SplitEvent[] {
    this.buffer += delta;
    return this.drain(false);
  }

  end(): SplitEvent[] {
    return this.drain(true);
  }

  private drain(final: boolean): SplitEvent[] {
    const events: SplitEvent[] = [];
    for (;;) {
      if (this.fence) {
        const text = this.buffer;
        const close = text.indexOf("```");
        if (close >= 0) {
          this.fence.body += text.slice(0, close);
          this.buffer = text.slice(close + 3);
          this.afterFence = true;
          events.push({ type: "fence", ...this.fence, state: "closed" });
          this.fence = null;
          continue;
        }
        const held = final ? 0 : (/`{1,2}$/.exec(text)?.[0].length ?? 0);
        this.fence.body += text.slice(0, text.length - held);
        this.buffer = text.slice(text.length - held);
        events.push({ type: "fence", ...this.fence, state: final ? "truncated" : "open" });
        if (final) this.fence = null;
        return events;
      }
      if (this.afterFence) {
        this.buffer = this.buffer.trimStart();
        if (this.buffer) this.afterFence = false;
      }
      if (this.inCode) {
        const close = this.buffer.indexOf("```");
        const end = close >= 0 ? close + 3 : final ? this.buffer.length : this.buffer.length - (/`{1,2}$/.exec(this.buffer)?.[0].length ?? 0);
        if (end > 0) events.push({ type: "text", text: this.buffer.slice(0, end) });
        this.buffer = this.buffer.slice(end);
        if (close < 0) return events;
        this.inCode = false;
        continue;
      }
      const start = this.buffer.indexOf("```");
      if (start < 0) {
        const held = final ? 0 : (/`{1,2}$/.exec(this.buffer)?.[0].length ?? 0);
        const end = this.buffer.length - held;
        if (end > 0) events.push({ type: "text", text: this.buffer.slice(0, end) });
        this.buffer = this.buffer.slice(end);
        return events;
      }
      if (start > 0) {
        events.push({ type: "text", text: this.buffer.slice(0, start) });
        this.buffer = this.buffer.slice(start);
      }
      const open = FENCE_OPEN.exec(this.buffer);
      if (!open || open.index > 0) {
        // Either the opening line is still arriving, or this is inline code such as ```x```.
        const inline = this.buffer.slice(3).includes("`");
        if (!final && !inline) return events;
        const end = inline ? this.buffer.indexOf("`", 3) : this.buffer.length;
        events.push({ type: "text", text: this.buffer.slice(0, end) });
        this.buffer = this.buffer.slice(end);
        if (!this.buffer) return events;
        // Step past the closing marks so they are not read as an opening.
        const marks = /^`+/.exec(this.buffer)?.[0].length ?? 0;
        events.push({ type: "text", text: this.buffer.slice(0, marks) });
        this.buffer = this.buffer.slice(marks);
        continue;
      }
      const info = open[1]!.trim();
      const label = FENCE_LABEL.exec(info);
      const rest = this.buffer.slice(open[0].length);
      const kind = label ? (label[1]!.toLowerCase() as FenceKind) : recogniseBody(rest, this.expected);
      if (kind === "undecided" && !final && !rest.includes("```")) return events;
      if (kind === "code" || kind === "undecided") {
        events.push({ type: "text", text: open[0] });
        this.buffer = rest;
        this.inCode = true;
        continue;
      }
      const heading = label ? label[2]!.trim() : LANGUAGE_TAG.test(info) ? "" : info;
      // Some models put the first block on the opening line instead of a title.
      const inlineBody = /^[{[<]/.test(heading);
      this.fence = { kind, title: inlineBody ? "" : cleanTitle(heading), body: inlineBody ? `${heading}\n` : "" };
      this.buffer = rest;
    }
  }
}

function cleanTitle(raw: string): string {
  return scrubInternalJargon(raw.replace(/^(?:title\s*[:=]\s*)/i, "").replace(/^["'“”]+|["'“”]+$/g, "").trim()).slice(0, 80).trim();
}

// ─────────────────────────────────────────────────────────────────────────────
// Visual fences: JSON blocks, one per line (tolerates arrays and wrappers)
// ─────────────────────────────────────────────────────────────────────────────

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

interface Frame {
  readonly char: "{" | "[";
  readonly start: number;
  /** Object key this container is the value of, when known. */
  readonly key: string | null;
}

interface VisualScan {
  readonly title?: string;
  readonly subtitle?: string;
  readonly scopeLabel?: string;
  readonly complete: Json[];
  /** The block still being written, closed after its last complete row. */
  readonly partial: Json | null;
}

function parseJson(text: string): Json | null {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/** Finds complete blocks, plus the open one cut back to its last complete nested value. */
export function scanVisualBody(body: string): VisualScan {
  const stack: Frame[] = [];
  const complete: Json[] = [];
  const header: { title?: string; subtitle?: string; scopeLabel?: string } = {};
  let inString = false;
  let escaped = false;
  let stringStart = 0;
  let lastString: string | null = null;
  let candidate: Frame | null = null;
  let safe: { end: number; closers: string } | null = null;

  const isBlockPosition = () => {
    const parent = stack.at(-1);
    if (!parent) return true;
    if (parent.char !== "[") return false;
    return stack.length === 1 || (stack.length === 2 && parent.key === "blocks");
  };
  const readHeader = (value: Json) => {
    for (const key of ["title", "subtitle", "scopeLabel"] as const) {
      if (typeof value[key] === "string" && value[key].trim()) header[key] = value[key].trim();
    }
  };

  for (let index = 0; index < body.length; index += 1) {
    const char = body[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') {
        inString = false;
        lastString = body.slice(stringStart, index);
      }
      continue;
    }
    if (char === '"') {
      inString = true;
      stringStart = index + 1;
    } else if (char === "{" || char === "[") {
      const frame: Frame = { char, start: index, key: stack.at(-1)?.char === "{" ? lastString : null };
      if (char === "{" && isBlockPosition()) {
        candidate = frame;
        safe = null;
      }
      stack.push(frame);
    } else if (char === "}" || char === "]") {
      const frame = stack.pop();
      if (!frame) continue;
      if (candidate && frame === candidate) {
        const value = parseJson(body.slice(frame.start, index + 1));
        candidate = null;
        safe = null;
        if (value && typeof value.type === "string") complete.push(value);
        else if (value) readHeader(value);
      } else if (stack.length === 0 && frame.char === "{") {
        const wrapper = parseJson(body.slice(frame.start, index + 1));
        if (wrapper) readHeader(wrapper);
      } else if (candidate) {
        const inner = stack.slice(stack.indexOf(candidate));
        safe = { end: index + 1, closers: inner.map((open) => (open.char === "{" ? "}" : "]")).reverse().join("") };
      }
    }
  }
  const root = stack[0];
  if (root?.char === "{" && /"blocks"\s*:/.test(body)) {
    // Wrapper object still open: its title is usable as soon as that string is complete.
    for (const key of ["title", "subtitle", "scopeLabel"] as const) {
      const match = new RegExp(`^[^\\[]*"${key}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`).exec(body.slice(root.start));
      if (match) header[key] = String(JSON.parse(match[1]!));
    }
  }
  const partial = candidate && safe ? parseJson(body.slice(candidate.start, safe.end) + safe.closers) : null;
  return { ...header, complete, partial: partial && typeof partial.type === "string" ? partial : null };
}

const text = (value: unknown, max: number): string | undefined => {
  if (typeof value !== "string" && typeof value !== "number") return undefined;
  const trimmed = String(value).trim().slice(0, max).trim();
  return trimmed || undefined;
};
const tone = (value: unknown) => (VISUAL_TONES as readonly unknown[]).includes(value) ? value : "neutral";
const list = (value: unknown, max: number): Json[] => (Array.isArray(value) ? value.filter(isRecord).slice(0, max) : []);
const numeric = (value: unknown): number | undefined => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^\s*-?\d+(?:\.\d+)?\s*%?\s*$/.test(value)) return Number.parseFloat(value);
  return undefined;
};

/** Accepts the harmless shape slips small models make; never changes a number. */
function normalizeBlock(raw: Json): Json {
  const base: Json = {
    ...raw,
    title: text(raw.title, 100),
    description: text(raw.description, 200),
    ...(raw.unit === undefined ? {} : { unit: text(raw.unit, 12) }),
  };
  switch (raw.type) {
    case "kpi_strip":
    case "kpi_grid":
      return {
        type: "kpi_strip",
        items: list(raw.items, 4).map((item) => ({
          label: text(item.label, 60), value: text(item.value, 40), detail: text(item.detail, 100), delta: text(item.delta, 24), tone: tone(item.tone),
        })),
      };
    case "leaderboard": {
      const rows = list(raw.rows ?? raw.items, 80);
      // Bars need a scale: percentages fill to 100, counts fill to the largest row.
      const scale = raw.unit === "%" ? 100 : Math.max(1, ...rows.map((row) => numeric(row.value) ?? 0));
      return {
        ...base,
        metricLabel: text(raw.metricLabel, 40),
        rows: rows.map((row) => ({
          label: text(row.label, 120), value: numeric(row.value), max: numeric(row.max) ?? scale, displayValue: text(row.displayValue, 32), tone: tone(row.tone),
          badges: (Array.isArray(row.badges) ? row.badges : []).flatMap((badge) => text(badge, 32) ?? []).slice(0, 3),
          stats: list(row.stats, 6).map((stat) => ({ label: text(stat.label, 32), value: text(stat.value, 32) })).filter((stat) => stat.label && stat.value),
          trend: list(row.trend, 24).map((point) => ({ label: text(point.label, 12), value: numeric(point.value) ?? null })).filter((point) => point.label),
        })),
      };
    }
    case "bar_chart":
    case "line_chart":
    case "area_chart":
    case "donut_chart": {
      const data = list(raw.data, 36);
      const series = list(raw.series, 4).map((entry) => ({ key: text(entry.key, 40), label: text(entry.label, 60) ?? text(entry.key, 60), tone: tone(entry.tone) }));
      const keys = new Set(series.map(({ key }) => key));
      const xKey = text(raw.xKey, 40) ?? Object.keys(data[0] ?? {}).find((key) => !keys.has(key));
      return {
        ...base,
        xKey,
        series,
        data: data.map((row) => Object.fromEntries(Object.entries(row).flatMap(([key, value]) => {
          if (keys.has(key)) {
            const amount = numeric(value);
            return amount === undefined ? [] : [[key, amount]];
          }
          return typeof value === "string" || typeof value === "number" ? [[key, typeof value === "string" ? value.slice(0, 80) : value]] : [];
        }))),
      };
    }
    case "progress_list":
      return {
        ...base,
        items: list(raw.items, 20).map((item) => ({
          label: text(item.label, 100), value: numeric(item.value), max: numeric(item.max) ?? 100, displayValue: text(item.displayValue, 40), sublabel: text(item.sublabel, 120), tone: tone(item.tone),
        })),
      };
    case "callout":
      return { type: "callout", tone: tone(raw.tone), title: text(raw.title, 100), body: text(raw.body ?? raw.text, 400) };
    default:
      return base;
  }
}

/** Snaps every habit completion rate back to the exact value read this turn. */
export function correctVerifiedHabitRates(
  block: WorkspaceVisualBlock,
  verifiedRates: ReadonlyMap<string, number>,
): WorkspaceVisualBlock {
  if (verifiedRates.size === 0) return block;
  const verifiedFor = (label: unknown, value: number) => {
    const verified = typeof label === "string" ? verifiedRates.get(normalizeEvidenceLabel(label)) : undefined;
    return verified === undefined || Math.abs(verified - value) < 0.05 ? undefined : verified;
  };
  if (block.type === "leaderboard") {
    if (block.unit !== "%" && !/consisten|complet|rate|%/i.test(block.metricLabel)) return block;
    return {
      ...block,
      rows: block.rows.map((row) => {
        const verified = verifiedFor(row.label, row.value);
        return verified === undefined ? row : { ...row, value: verified, displayValue: `${verified}%` };
      }),
    };
  }
  if ((block.type === "bar_chart" || block.type === "donut_chart") && block.series.length === 1 &&
    (block.unit === "%" || block.yDomain === "percent")) {
    const key = block.series[0]!.key;
    return {
      ...block,
      data: block.data.map((row) => {
        const verified = typeof row[key] === "number" ? verifiedFor(row[block.xKey], row[key]) : undefined;
        return verified === undefined ? row : { ...row, [key]: verified };
      }),
    };
  }
  return block;
}

function toVisualBlock(raw: Json, evidence: TurnEvidence): WorkspaceVisualBlock | null {
  const parsed = WorkspaceVisualBlockSchema.safeParse(normalizeBlock(raw));
  if (!parsed.success) return null;
  const block = correctVerifiedHabitRates(parsed.data, evidence.verifiedHabitRates);
  if (block.type === "callout") return { ...block, body: scrubInternalJargon(block.body) };
  return "description" in block && block.description ? { ...block, description: scrubInternalJargon(block.description) } : block;
}

function buildVisual(title: string, body: string, done: boolean, evidence: TurnEvidence): StreamedVisualReport {
  const scan = scanVisualBody(body);
  const blocks = scan.complete.flatMap((raw) => toVisualBlock(raw, evidence) ?? []).slice(0, 6);
  if (!done && scan.partial && blocks.length < 6) {
    const open = toVisualBlock(scan.partial, evidence);
    if (open) blocks.push(open);
  }
  const subtitle = text(scan.subtitle, 200);
  const scopeLabel = text(scan.scopeLabel, 120);
  return {
    kind: "workspace.visual_report",
    status: done ? "complete" : "streaming",
    title: title || cleanTitle(scan.title ?? "") || DEFAULT_TITLES.visual,
    ...(subtitle ? { subtitle: scrubInternalJargon(subtitle) } : {}),
    ...(scopeLabel ? { scopeLabel } : {}),
    blocks,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Widget fences: one self-contained HTML fragment
// ─────────────────────────────────────────────────────────────────────────────

/** Splits a (possibly unfinished) HTML fragment into markup, styles, and scripts. */
export function parseWidgetBody(body: string): { html: string; css: string; script: string; openTag: "script" | "style" | null } {
  let rest = body.replace(/<!--[\s\S]*?-->/g, "");
  const styles: string[] = [];
  const scripts: string[] = [];
  let openTag: "script" | "style" | null = null;
  rest = rest.replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (_match, css: string) => {
    styles.push(css);
    return "";
  });
  // A script with a `src` stays in the markup so the screening refuses the widget.
  rest = rest.replace(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script\s*>/gi, (_match, code: string) => {
    scripts.push(code);
    return "";
  });
  rest = rest.replace(/<style\b[^>]*>([\s\S]*)$/i, (_match, css: string) => {
    openTag = "style";
    styles.push(css.slice(0, css.lastIndexOf("}") + 1));
    return "";
  });
  rest = rest.replace(/<script\b(?![^>]*\bsrc\s*=)[^>]*>[\s\S]*$/i, () => {
    openTag = "script";
    return "";
  });
  const html = rest
    .replace(/<!doctype[^>]*>/gi, "")
    .replace(/<title\b[^>]*>[\s\S]*?<\/title\s*>/gi, "")
    .replace(/<meta\s+(?:charset\s*=|name\s*=\s*["']?viewport)[^>]*>/gi, "")
    .replace(/<\/?(?:html|head|body)\b[^>]*>/gi, "")
    .trim();
  return { html, css: styles.join("\n").trim(), script: scripts.join("\n;\n").trim(), openTag };
}

function buildWidget(title: string, body: string, state: "open" | "closed" | "truncated", evidence: TurnEvidence): StreamedSandboxedUi {
  const name = title || DEFAULT_TITLES.widget;
  const blocked = (message: string): StreamedSandboxedUi => ({ kind: "workspace.sandboxed_ui", status: "blocked", title: name, message });
  if (evidence.hasUntrustedContent) return blocked(WIDGET_UNTRUSTED_MESSAGE);
  if (!evidence.hasVerifiedRead) return blocked(WIDGET_NOT_VERIFIED_MESSAGE);
  const { html, css, script, openTag } = parseWidgetBody(body);
  const violations = findSandboxedUiViolations({ html, css, jsFunctions: script, jsExpressions: [] });
  if (violations.length > 0) return blocked(`This view was refused because it tried to ${describeSandboxedUiViolations(violations)}.`);
  if (html.length > SANDBOXED_UI_LIMITS.html || css.length > SANDBOXED_UI_LIMITS.css || script.length > SANDBOXED_UI_LIMITS.jsFunctions) {
    return blocked("This view grew too large to show here. Ask me for a simpler version.");
  }
  if (state === "open") {
    const cut = html.lastIndexOf("<") > html.lastIndexOf(">") ? html.lastIndexOf("<") : html.length;
    return { kind: "workspace.sandboxed_ui", status: "streaming", title: name, css, html: html.slice(0, cut) };
  }
  if (state === "truncated" && (openTag !== null || !/>\s*$/.test(body))) return blocked(WIDGET_CUT_OFF_MESSAGE);
  const widget = SandboxedUiInputSchema.safeParse({
    title: name, initialHeight: DEFAULT_WIDGET_HEIGHT, css, html, jsFunctions: script, jsExpressions: [],
  });
  return widget.success ? { kind: "workspace.sandboxed_ui", status: "complete", ...widget.data } : blocked(WIDGET_INVALID_MESSAGE);
}

// ─────────────────────────────────────────────────────────────────────────────
// Message parts
// ─────────────────────────────────────────────────────────────────────────────

type UiPart =
  | { readonly type: "data-visual-report"; readonly data: StreamedVisualReport }
  | { readonly type: "data-sandboxed-ui"; readonly data: StreamedSandboxedUi }
  | { readonly type: "text"; readonly text: string };

function finishFence(event: Extract<SplitEvent, { type: "fence" }>, evidence: TurnEvidence): UiPart {
  if (event.kind === "widget") {
    return { type: "data-sandboxed-ui", data: buildWidget(event.title, event.body, event.state, evidence) };
  }
  if (!evidence.hasVerifiedRead) return { type: "text", text: VISUAL_NOT_VERIFIED_MESSAGE };
  const report = buildVisual(event.title, event.body, true, evidence);
  return {
    type: "data-visual-report",
    data: report.blocks.length > 0 ? report
      : { ...report, blocks: [{ type: "callout", tone: "reminder", body: VISUAL_INVALID_MESSAGE }] },
  };
}

/** Converts a finished reply's parts for storage, applying exactly the live-stream rules. */
export function materializeStreamedUi(
  parts: readonly Record<string, unknown>[],
  evidence: TurnEvidence,
  expected: ExpectedUi = {},
): Record<string, unknown>[] {
  return parts.flatMap<Record<string, unknown>>((part, index) => {
    if (part.type !== "text" || typeof part.text !== "string" || !part.text.includes("```")) return [part];
    // A visual written before the read that would justify it is unverified, live and stored alike.
    const readBefore = parts.slice(0, index).some((earlier) => earlier.state === "output-available");
    const scoped: TurnEvidence = { ...evidence, hasVerifiedRead: evidence.hasVerifiedRead && readBefore };
    const splitter = new FenceSplitter(expected);
    const events: SplitEvent[] = [];
    for (const event of [...splitter.push(part.text), ...splitter.end()]) {
      const previous = events.at(-1);
      // Prose around an ordinary code block arrives in pieces but is one passage.
      if (event.type === "text" && previous?.type === "text") events[events.length - 1] = { type: "text", text: previous.text + event.text };
      else if (event.type === "text" || event.state !== "open") events.push(event);
    }
    return events.flatMap<Record<string, unknown>>((event) => {
      if (event.type === "text") return event.text.trim() ? [{ ...part, text: event.text }] : [];
      const finished = finishFence(event, scoped);
      return [finished.type === "text" ? { ...part, text: finished.text } : { ...finished }];
    });
  });
}

const VISUAL_UPDATE_MS = 60;
const WIDGET_UPDATE_MS = 200;

type Chunk = Record<string, unknown> & { type?: unknown };

/**
 * Live counterpart of {@link materializeStreamedUi}: rewrites the UI chunk stream
 * so fences become growing data parts. Data parts re-use one id per fence, so the
 * client updates the visual in place instead of appending copies.
 */
export function createStreamedUiTransform(
  evidence: TurnEvidence,
  options: { readonly expected?: ExpectedUi; readonly now?: () => number } = {},
): TransformStream<unknown, unknown> {
  const now = options.now ?? Date.now;
  type Controller = TransformStreamDefaultController<unknown>;
  const session = globalThis.crypto.randomUUID().slice(0, 8);
  let fenceCount = 0;
  let textCount = 0;
  const texts = new Map<string, { splitter: FenceSplitter; openId: string | null; fence: { id: string; sentAt: number; signature: string } | null; start: Chunk }>();

  const writeText = (controller: Controller, sourceId: string, value: string) => {
    const state = texts.get(sourceId)!;
    if (!state.openId) {
      if (!value.trim()) return;
      state.openId = textCount === 0 ? sourceId : `${sourceId}-${textCount}`;
      textCount += 1;
      controller.enqueue({ ...state.start, id: state.openId });
    }
    controller.enqueue({ type: "text-delta", id: state.openId, delta: value });
  };
  const closeText = (controller: Controller, sourceId: string) => {
    const state = texts.get(sourceId)!;
    if (state.openId) controller.enqueue({ type: "text-end", id: state.openId });
    state.openId = null;
  };

  const handle = (controller: Controller, sourceId: string, events: SplitEvent[]) => {
    const state = texts.get(sourceId)!;
    for (const event of events) {
      if (event.type === "text") {
        writeText(controller, sourceId, event.text);
        continue;
      }
      closeText(controller, sourceId);
      state.fence ??= { id: `ui-${session}-${fenceCount++}`, sentAt: 0, signature: "" };
      const { fence } = state;
      if (event.state !== "open") {
        state.fence = null;
        const finished = finishFence(event, evidence);
        if (finished.type === "text") {
          writeText(controller, sourceId, `${finished.text}\n\n`);
          closeText(controller, sourceId);
        } else {
          controller.enqueue({ ...finished, id: fence.id });
        }
        continue;
      }
      const time = now();
      if (event.kind === "visual") {
        if (!evidence.hasVerifiedRead || (fence.signature && time - fence.sentAt < VISUAL_UPDATE_MS)) continue;
        const report = buildVisual(event.title, event.body, false, evidence);
        const signature = JSON.stringify(report);
        if (signature === fence.signature) continue;
        Object.assign(fence, { sentAt: time, signature });
        controller.enqueue({ type: "data-visual-report", id: fence.id, data: report });
      } else {
        if (fence.signature === "blocked" || (fence.signature && time - fence.sentAt < WIDGET_UPDATE_MS)) continue;
        const widget = buildWidget(event.title, event.body, "open", evidence);
        const signature = widget.status === "streaming" ? `${widget.html.length}:${widget.css.length}` : "blocked";
        if (signature === fence.signature) continue;
        Object.assign(fence, { sentAt: time, signature });
        controller.enqueue({ type: "data-sandboxed-ui", id: fence.id, data: widget });
      }
    }
  };
  const finish = (controller: Controller, sourceId: string) => {
    const state = texts.get(sourceId);
    if (!state) return;
    handle(controller, sourceId, state.splitter.end());
    closeText(controller, sourceId);
    texts.delete(sourceId);
  };

  return new TransformStream<unknown, unknown>({
    transform(raw, controller) {
      const chunk = raw as Chunk;
      const id = String(chunk?.id ?? "text");
      if (chunk?.type === "text-start") {
        texts.set(id, { splitter: new FenceSplitter(options.expected), openId: null, fence: null, start: chunk });
      } else if (chunk?.type === "text-delta" && typeof chunk.delta === "string") {
        if (!texts.has(id)) texts.set(id, { splitter: new FenceSplitter(options.expected), openId: null, fence: null, start: { type: "text-start", id } });
        handle(controller, id, texts.get(id)!.splitter.push(chunk.delta));
      } else if (chunk?.type === "text-end") {
        finish(controller, id);
      } else {
        if (chunk?.type === "finish" || chunk?.type === "abort" || chunk?.type === "error" || chunk?.type === "finish-step") {
          for (const open of [...texts.keys()]) finish(controller, open);
        }
        controller.enqueue(raw);
      }
    },
    flush(controller) {
      for (const open of [...texts.keys()]) finish(controller, open);
    },
  });
}
