import { describe, expect, it } from "vitest";
import { followAfterScroll, sentScrollTop, TOP_GAP } from "@/lib/scroll";

describe("sentScrollTop", () => {
  it("puts a short message just under the top", () => {
    expect(sentScrollTop(1000, 60, 800)).toBe(1000 - TOP_GAP);
  });
  it("shows only the end of a tall message, so the reply has room", () => {
    expect(sentScrollTop(1000, 900, 800)).toBe(1900 - 280);
  });
  it("never goes above the start", () => {
    expect(sentScrollTop(16, 60, 800)).toBe(0);
  });
});

describe("followAfterScroll", () => {
  const at = { view: 500, height: 2000, padded: false };
  it("stops the moment the person moves up", () => {
    expect(followAfterScroll(true, { ...at, top: 1400, last: 1500 })).toBe(false);
  });
  it("starts again at the end of the reply", () => {
    expect(followAfterScroll(false, { ...at, top: 1490, last: 1400 })).toBe(true);
    expect(followAfterScroll(false, { ...at, top: 1000, last: 900 })).toBe(false);
  });
  it("doesn't start at the end of the room kept below a short reply", () => {
    expect(followAfterScroll(false, { ...at, padded: true, top: 1500, last: 1400 })).toBe(false);
  });
  it("isn't stopped by content shrinking under the view", () => {
    expect(followAfterScroll(true, { ...at, height: 1900, top: 1400, last: 1500 })).toBe(true);
  });
});
