import { describe, expect, it } from "vitest";
import { createTextPacingTransform, splitIntoBeats } from "../domain/policies/text-pacing-policy";

async function run(chunks: unknown[]) {
  const waits: number[] = [];
  const out: Array<Record<string, unknown>> = [];
  const source = new ReadableStream<unknown>({ start(controller) { chunks.forEach((chunk) => controller.enqueue(chunk)); controller.close(); } });
  const reader = source.pipeThrough(createTextPacingTransform(async (ms) => { waits.push(ms); })).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { out, waits };
    out.push(value as Record<string, unknown>);
  }
}
const LUMP = "You have been **most consistent** with Drink 2L water.\n\n- Exercise at 89.1%\n- Read 20 pages\n\n".repeat(12);

describe("text pacing", () => {
  it("spreads a lump over short beats without changing a character", async () => {
    const { out, waits } = await run([{ type: "text-delta", id: "t", delta: LUMP }]);
    expect(out.length).toBeGreaterThan(5);
    expect(out.every((chunk) => chunk.id === "t")).toBe(true);
    expect(out.map((chunk) => chunk.delta).join("")).toBe(LUMP);
    expect(waits.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(480);
  });

  it("adds no delay when the model already streams in small pieces", async () => {
    const small = ["Hello ", "there, ", "you have ", "**5** tasks."].map((delta) => ({ type: "text-delta", id: "t", delta }));
    const { out, waits } = await run(small);
    expect(out).toEqual(small);
    expect(waits).toEqual([]);
  });

  it("keeps everything else in order", async () => {
    const chunks = [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: LUMP }, { type: "text-end", id: "t" }, { type: "data-visual-report", id: "ui-1", data: {} }];
    const types = (await run(chunks)).out.map((chunk) => chunk.type);
    expect(types[0]).toBe("text-start");
    expect(types.slice(-2)).toEqual(["text-end", "data-visual-report"]);
  });

  it("keeps whitespace intact at every split size", () => {
    for (const size of [1, 7, 12, 40]) expect(splitIntoBeats("  a b\n\nc  ", size).join("")).toBe("  a b\n\nc  ");
  });
});
