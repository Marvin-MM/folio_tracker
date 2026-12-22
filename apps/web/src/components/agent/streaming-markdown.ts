/**
 * Helpers for rendering Markdown while it is still being written.
 *
 * A reply is split into top-level blocks so finished blocks never re-render, and
 * only the last, unfinished block is repaired: a half-typed `**bold` or table
 * header must not flash as raw syntax before its closing characters arrive.
 */

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const LIST_ITEM = /^\s{0,3}(?:[-*+]|\d{1,9}[.)])\s+/;

export function splitMarkdownBlocks(markdown: string): string[] {
  const blocks: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const flush = () => {
    const block = current.join("\n").trimEnd();
    if (block.trim()) blocks.push(block);
    current = [];
  };
  lines.forEach((line, index) => {
    const marker = FENCE.exec(line)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = null;
    }
    if (line.trim() || fence) {
      current.push(line);
      return;
    }
    // A blank line inside a list keeps the list together; anywhere else it ends the block.
    const next = lines.slice(index + 1).find((candidate) => candidate.trim());
    if (next && current[0] !== undefined && LIST_ITEM.test(current[0]) && (LIST_ITEM.test(next) || /^\s{2,}\S/.test(next))) current.push(line);
    else flush();
  });
  flush();
  return blocks;
}

const cellCount = (row: string) => row.trim().replace(/^\||\|$/g, "").split("|").length;

/** Makes the unfinished last block safe to render as it stands. */
export function repairStreamingMarkdown(block: string): string {
  const lines = block.split("\n");
  if (FENCE.test(lines[0] ?? "")) return block;

  // A table is only a table once its delimiter row is complete.
  if (/^\s*\|/.test(lines[0] ?? "")) {
    const delimiter = lines[1];
    const ready = delimiter !== undefined && /^\s*\|?(?:\s*:?-+:?\s*\|)*\s*:?-+:?\s*\|?\s*$/.test(delimiter) && cellCount(delimiter) >= cellCount(lines[0]!);
    return ready ? block : "";
  }

  // A lone list, heading, or quote marker, dashes, or a half-typed code fence would flash as raw syntax.
  while (lines.length > 0 && /^\s*(?:[-*+=]+|#{1,6}|\d{1,9}[.)]?|>|`{1,2}|~{1,2})\s*$/.test(lines.at(-1)!)) lines.pop();
  let text = lines.join("\n");

  text = text.replace(/!?\[([^\]\n]*)\]\([^)\n]*$/, "$1").replace(/!?\[([^\]\n]*)$/, "$1");
  if (((text.match(/`/g) ?? []).length) % 2 === 1) {
    return /`\s*$/.test(text) ? text.replace(/`\s*$/, "") : `${text}\``;
  }
  const prose = text.replace(/`[^`]*`/g, "");
  const close = (marker: string, count: number) => {
    if (count % 2 === 0) return;
    const trimmed = text.trimEnd();
    text = trimmed.endsWith(marker) ? trimmed.slice(0, -marker.length) : `${trimmed}${marker}`;
  };
  const withoutBullets = prose.replace(/^\s*\*\s+/gm, "");
  const strong = (withoutBullets.match(/\*\*/g) ?? []).length;
  const emphasis = (withoutBullets.replace(/\*\*/g, "").match(/\*/g) ?? []).length;
  if (strong % 2 === 1 && emphasis % 2 === 1 && /\*\*[^*\s][^*]*\*$/.test(text)) return `${text}*`;
  close("*", emphasis);
  close("**", strong);
  close("~~", (prose.match(/~~/g) ?? []).length);
  return text;
}
