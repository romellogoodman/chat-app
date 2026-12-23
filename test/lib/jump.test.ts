import { describe, expect, it } from "vitest";
import { matchRanges } from "@/lib/search";

describe("matchRanges", () => {
  it("finds words that start a word, whatever the case", () => {
    const text = "Stream the Stream; upstream";
    expect(matchRanges(text, ["stream"]).map(([a, b]) => text.slice(a, b))).toEqual(["Stream", "Stream"]);
  });
  it("treats regex characters as text and orders several words", () => {
    expect(matchRanges("b (a) b", ["b", "(a"])).toEqual([[0, 1], [2, 4], [6, 7]]);
  });
});
