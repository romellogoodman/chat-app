import { describe, expect, it } from "vitest";
import { diffRows } from "@/lib/diff";
import {
  cancelComment,
  clearSent,
  commentMessage,
  getComments,
  lineName,
  locate,
  pickRange,
  saveComment,
  startComment,
  typeComment,
} from "@/lib/review-comments";

// 0 @@ · 1 one · 2 -old · 3 +new · 4 +more · 5 two · 6 @@ · 7 nine · 8 -gone · 9 ten
const rows = diffRows("@@ -1,3 +1,4 @@\n one\n-old\n+new\n+more\n two\n@@ -9,3 +10,2 @@\n nine\n-gone\n ten\n");
const lines = (from: number, to = from) => rows.slice(from, to + 1);
const ended = { ended: true };

describe("ranges", () => {
  it("run either way and stop at the hunk's edge", () => {
    expect(pickRange(rows, 2, 4)).toEqual([2, 4]);
    expect(pickRange(rows, 4, 2)).toEqual([2, 4]);
    expect(pickRange(rows, 4, 9)).toEqual([4, 5]);
    expect(pickRange(rows, 8, 1)).toEqual([7, 8]);
  });

  it("are named by their lines in the new file", () => {
    expect(lineName(lines(2, 4))).toBe("lines 2 to 3");
    expect(lineName(lines(3))).toBe("line 2");
    expect(lineName(lines(8))).toBe("removed line 10");
  });

  it("are found again after the lines move, or not at all", () => {
    const later = diffRows("@@ -1,3 +21,4 @@\n one\n-old\n+new\n+more\n two\n");
    expect(locate(later, lines(3, 4))).toEqual([3, 4]);
    expect(locate(later, lines(8))).toBeNull();
    // The same words twice: the nearer number wins.
    const twice = diffRows("@@ -1 +1,3 @@\n+x\n a\n+x\n");
    expect(locate(twice, [twice[3]])).toEqual([3, 3]);
  });
});

describe("commentMessage", () => {
  const one = (from: number, to = from, text = "Fix this") =>
    commentMessage([{ path: "src/a.ts", lines: lines(from, to), text }], ended);

  it("gives the file, line, quote and comment", () => {
    expect(one(3)).toBe(
      "A comment on the changes you made. Line numbers are the file's, as it was right after that run.\n\n" +
        "Comment 1: src/a.ts, line 2 (added)\n```\nnew\n```\nFix this",
    );
  });

  it("says a line was removed, and where", () => {
    expect(one(8)).toContain("src/a.ts, line 10 before the run (this line was removed, just above what is now line 11)\n```\ngone\n```");
    expect(commentMessage([{ path: "a", lines: lines(8), fileDeleted: true, text: "x" }], ended)).toContain("the whole file was deleted");
  });

  it("marks removed and added lines in a mixed range", () => {
    expect(one(1, 4)).toContain("lines 1 to 3 (in the quote, lines starting with - were removed and with + were added)\n```\n one\n-old\n+new\n+more\n```");
  });

  it("uses a fence longer than any backticks in the quote", () => {
    const fenced = diffRows("@@ -0,0 +1,2 @@\n+````md\n+```\n");
    const message = commentMessage([{ path: "README.md", lines: fenced.slice(1), text: "x" }], ended);
    expect(message).toContain("`````\n````md\n```\n`````");
  });

  it("trims long lines and long ranges", () => {
    const long = diffRows(`@@ -0,0 +1,30 @@\n+${"y".repeat(500)}\n${"+z\n".repeat(29)}`);
    const message = commentMessage([{ path: "a", lines: long.slice(1), text: "x" }], ended);
    expect(message).toContain(`${"y".repeat(160)}…\n`);
    expect(message).toContain("… (22 more lines)");
    expect(message.length).toBeLessThan(600);
  });

  it("keeps an odd file name on one line, and says when things have moved or gone", () => {
    const message = commentMessage([{ path: "x\ny", lines: lines(3), text: "a", gone: true }], { ended: false, undone: true });
    expect(message).toContain('"x\\ny", line 2');
    expect(message).toContain("may have moved");
    expect(message).toContain("since been undone");
    expect(message).toContain("no longer in the diff");
  });
});

describe("the store", () => {
  it("keeps what's typed, drops empty boxes and clears only what was sent", () => {
    const key = "m1:abc";
    startComment(key, "a", lines(3));
    const first = startComment(key, "a", lines(4));
    expect(getComments(key).a).toHaveLength(1);
    typeComment(key, "a", first, "keep me");
    const second = startComment(key, "b", lines(3));
    typeComment(key, "b", second, "half written");
    saveComment(key, "a", first);
    expect(getComments(key).a[0]).toMatchObject({ text: "keep me", draft: undefined });
    const untouched = getComments(key).b;
    clearSent(key, [first]);
    expect(getComments(key)).toEqual({ b: untouched });
    cancelComment(key, "b", second);
    expect(getComments(key)).toEqual({});
  });
});
