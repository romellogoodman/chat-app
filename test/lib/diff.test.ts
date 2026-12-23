import { describe, expect, it } from "vitest";
import { countDiff, diffRows, splitPatch, wholeLines } from "@/lib/diff";

const chunk = (name: string, body: string) => `diff --git a/${name} b/${name}\nindex 1..2 100644\n--- a/${name}\n+++ b/${name}\n${body}`;
const numbers = (patch: string) => diffRows(patch).filter((r) => r.kind !== "hunk").map((r) => [r.kind, r.n, r.text]);

describe("diffRows", () => {
  it("numbers the lines of several hunks", () => {
    const patch = chunk("a", "@@ -1,2 +1,3 @@\n one\n+new\n two\n@@ -10,2 +11,1 @@ fn\n-gone\n ten\n");
    expect(numbers(patch)).toEqual([
      ["ctx", 1, "one"],
      ["add", 2, "new"],
      ["ctx", 3, "two"],
      ["del", 10, "gone"],
      ["ctx", 11, "ten"],
    ]);
  });

  it("keeps changed lines that look like headers", () => {
    // "++i;" added and "-- note" removed, as git writes them.
    const patch = chunk("a.sql", "@@ -1,2 +1,2 @@\n--- note\n+++i;\n end\n");
    expect(numbers(patch)).toEqual([
      ["del", 1, "-- note"],
      ["add", 1, "++i;"],
      ["ctx", 2, "end"],
    ]);
  });

  it("says where a removed line was in the new file", () => {
    const at = (patch: string) => diffRows(patch).filter((r) => r.kind === "del").map((r) => r.at);
    expect(at("@@ -3,3 +3,1 @@\n a\n-b\n-c\n")).toEqual([4, 4]);
    // Nothing left of the hunk: it sat after line 7.
    expect(at("@@ -8,1 +7,0 @@\n-x\n")).toEqual([8]);
  });

  it("counts", () => {
    expect(countDiff("@@ -1 +1,2 @@\n-a\n+b\n+c\n\\ No newline at end of file\n")).toEqual({ added: 2, removed: 1 });
  });
});

describe("splitPatch", () => {
  const paths = (patch: string) => splitPatch(patch).map((f) => f.path);

  it("names each file, spaces and all", () => {
    const spaced = "diff --git a/x b/y.txt b/x b/y.txt\n--- a/x b/y.txt\t\n+++ b/x b/y.txt\t\n@@ -1 +1 @@\n-a\n+b\n";
    expect(paths(chunk("src/a.ts", "@@ -1 +1 @@\n-a\n+b\n") + spaced)).toEqual(["src/a.ts", "x b/y.txt"]);
  });

  it("names deleted, binary and empty files", () => {
    expect(
      paths(
        "diff --git a/old b/old\ndeleted file mode 100644\n--- a/old\n+++ /dev/null\n@@ -1 +0,0 @@\n-a\n" +
          "diff --git a/my pic.png b/my pic.png\nindex 1..2 100644\nBinary files a/my pic.png and b/my pic.png differ\n" +
          "diff --git a/empty b/empty\nnew file mode 100644\nindex 000..e69\n",
      ),
    ).toEqual(["old", "my pic.png", "empty"]);
  });

  it("unquotes names with quotes, tabs and escaped bytes", () => {
    const q = '"a/a\\"b\\tc.txt"';
    const b = '"b/a\\"b\\tc.txt"';
    expect(paths(`diff --git ${q} ${b}\n--- ${q}\n+++ ${b}\n@@ -1 +1 @@\n-a\n+b\n`)).toEqual(['a"b\tc.txt']);
    expect(paths('diff --git "a/x\\ny" "b/x\\ny"\nnew file mode 100644\n')).toEqual(["x\ny"]);
  });

  it("drops the half line of a patch that was cut off", () => {
    expect(wholeLines("@@ -1 +1 @@\n+whole\n+hal")).toBe("@@ -1 +1 @@\n+whole\n");
  });
});
