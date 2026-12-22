/**
 * Some providers send a reply as a handful of large lumps. This spreads a lump
 * over a few short beats so it reads as writing; providers that already stream
 * word by word pass through untouched, and no lump is held back for longer than
 * `MAX_LUMP_MS`.
 */
const SMALL_ENOUGH = 32;
const BEAT_MS = 24;
const MAX_LUMP_MS = 480;

type TextDelta = { readonly type: "text-delta"; readonly id?: string; readonly delta: string };

function isTextDelta(chunk: unknown): chunk is TextDelta {
  const candidate = chunk as { type?: unknown; delta?: unknown } | null;
  return candidate?.type === "text-delta" && typeof candidate.delta === "string";
}

/** Splits text into word groups of at least `size` characters without dropping whitespace. */
export function splitIntoBeats(text: string, size: number): string[] {
  const beats: string[] = [];
  let current = "";
  for (const word of text.match(/\s*\S+|\s+$/g) ?? [text]) {
    current += word;
    if (current.length >= size) {
      beats.push(current);
      current = "";
    }
  }
  if (current) beats.push(current);
  return beats;
}

export function createTextPacingTransform(
  wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
): TransformStream<unknown, unknown> {
  return new TransformStream<unknown, unknown>({
    async transform(chunk, controller) {
      if (!isTextDelta(chunk) || chunk.delta.length <= SMALL_ENOUGH) {
        controller.enqueue(chunk);
        return;
      }
      const maxBeats = Math.floor(MAX_LUMP_MS / BEAT_MS);
      const beats = splitIntoBeats(chunk.delta, Math.max(12, Math.ceil(chunk.delta.length / maxBeats)));
      for (const [index, delta] of beats.entries()) {
        if (index > 0) await wait(BEAT_MS);
        controller.enqueue({ ...chunk, delta });
      }
    },
  });
}
