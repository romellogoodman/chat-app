import { describe, expect, it } from "vitest";
import {
  IDLE_MS,
  idleMs,
  joinWords,
  liveDue,
  liveWords,
  NOTHING_SETTLED,
  passQuery,
  promptFor,
  settle,
  TAIL_KEEP,
  TAIL_MAX,
  type Segment,
} from "@/lib/whisper";

describe("idleMs", () => {
  it("takes a positive number from the environment, else three minutes", () => {
    expect(idleMs("5000")).toBe(5000);
    for (const v of [undefined, "", "0", "-1", "soon", "Infinity"]) expect(idleMs(v)).toBe(IDLE_MS);
  });
});

describe("liveDue", () => {
  const base = { busy: false, now: 10_000, lastSent: 8_000, chunks: 5, sentChunks: 3 };
  it("sends when idle, with unheard audio, at least 1.2s after the last pass", () => {
    expect(liveDue(base)).toBe(true);
    expect(liveDue({ ...base, busy: true })).toBe(false);
    expect(liveDue({ ...base, sentChunks: 5 })).toBe(false);
    expect(liveDue({ ...base, lastSent: 9_000 })).toBe(false);
    expect(liveDue({ ...base, lastSent: 8_800 })).toBe(true);
  });
});

describe("words", () => {
  it("joins non-empty pieces with single spaces", () => {
    expect(joinWords(" hello ", undefined, "", "world ")).toBe("hello world");
    expect(liveWords({ text: "kept", at: 3 }, " tail ")).toBe("kept tail");
    expect(liveWords(NOTHING_SETTLED, undefined)).toBe("");
  });

  it("prompts with the last 200 or so characters, starting at a word", () => {
    expect(promptFor({ text: "  short  ", at: 1 })).toBe("short");
    const words = Array.from({ length: 100 }, (_, i) => `w${i}`).join(" ");
    const p = promptFor({ text: words, at: 1 });
    expect(p.length).toBeLessThanOrEqual(200);
    expect(words.endsWith(p)).toBe(true);
    expect(words.includes(" " + p)).toBe(true); // starts on a word boundary
    expect(promptFor({ text: "x".repeat(300), at: 1 })).toBe("x".repeat(200));
  });

  it("builds the pass query", () => {
    expect(passQuery(NOTHING_SETTLED, false)).toBe("");
    expect(passQuery(NOTHING_SETTLED, true)).toBe("?live=1");
    expect(passQuery({ text: "hi there", at: 12.5 }, false)).toBe("?from=12.5&prompt=hi+there");
  });
});

describe("settle", () => {
  const segs = (...ends: number[]): Segment[] => ends.map((end, i) => [i ? ends[i - 1] : 0, end, `s${i}`]);

  it("settles nothing while the tail is short", () => {
    const pass = { text: "", segments: segs(5, 10, 20), duration: TAIL_MAX };
    expect(settle(NOTHING_SETTLED, pass)).toBe(NOTHING_SETTLED);
  });

  it("settles nothing with fewer than two segments", () => {
    expect(settle(NOTHING_SETTLED, { text: "", segments: segs(30), duration: 30 })).toBe(NOTHING_SETTLED);
    expect(settle(NOTHING_SETTLED, { text: "", duration: 30 })).toBe(NOTHING_SETTLED);
  });

  it("settles the segments that end at least TAIL_KEEP seconds before the end", () => {
    const duration = 30;
    const r = settle({ text: "earlier", at: 0 }, { text: "", segments: segs(10, 20, 24, 28), duration });
    expect(duration - TAIL_KEEP).toBe(24);
    expect(r).toEqual({ text: "earlier s0 s1 s2", at: 24 });
  });

  it("with one long segment still open, settles all but the last once the tail is twice too long", () => {
    // Every segment ends inside the kept tail, but the tail is past 2 × TAIL_MAX.
    const duration = 60;
    const r = settle(NOTHING_SETTLED, { text: "", segments: [[0, 55, "a"], [55, 59, "b"]], duration });
    expect(r).toEqual({ text: "a", at: 55 });
    expect(settle(NOTHING_SETTLED, { text: "", segments: [[0, 45, "a"], [45, 47, "b"]], duration: 47 })).toEqual(NOTHING_SETTLED);
  });
});
