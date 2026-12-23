import { describe, expect, it } from "vitest";
import { clock, fileSize, tildePath } from "@/lib/format";

describe("fileSize", () => {
  it.each([
    [0, "0 B"],
    [1023, "1023 B"],
    [1024, "1 KB"],
    [12_000, "12 KB"],
    [1024 * 1024, "1.0 MB"],
    [3.44 * 1024 * 1024, "3.4 MB"],
  ])("%d → %s", (bytes, text) => expect(fileSize(bytes)).toBe(text));
});

describe("tildePath", () => {
  it.each([
    ["/Users/sam/code/app", "~/code/app"],
    ["/Users/sam", "~"],
    ["/Users", "/Users"],
    ["/Volumes/Work/Users/sam", "/Volumes/Work/Users/sam"],
  ])("%s → %s", (path, text) => expect(tildePath(path)).toBe(text));
});

describe("clock", () => {
  it("shows the hour and two-digit minutes", () => {
    expect(clock(new Date(2026, 0, 5, 15, 7).getTime())).toMatch(/\b(3|15)\D07/);
  });
});
