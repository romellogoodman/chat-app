import { describe, expect, it } from "vitest";
import { groupSteps, liveWords, summarize, type Tool } from "@/lib/step-groups";
import type { AgentStep } from "@/lib/types";

let n = 0;
const tool = (name: string, args: Record<string, unknown> = {}, more: Partial<Tool> = {}): Tool => ({
  type: "tool",
  id: `t${n++}`,
  name,
  args,
  status: "done",
  ...more,
});
const text = (t: string): AgentStep => ({ type: "text", text: t });
const think: AgentStep = { type: "thinking", text: "hm" };

describe("groupSteps", () => {
  it("folds each stretch between texts", () => {
    const steps = [think, tool("read"), tool("read"), text("a"), tool("bash"), text("b")];
    expect(groupSteps(steps)).toEqual([
      { kind: "work", indexes: [0, 1, 2] },
      { kind: "text", index: 3 },
      { kind: "work", indexes: [4] },
      { kind: "text", index: 5 },
    ]);
  });

  it("doesn't split on empty text or thinking", () => {
    const steps = [tool("read"), text("  "), { type: "thinking", text: "" } as AgentStep, tool("read")];
    expect(groupSteps(steps)).toEqual([{ kind: "work", indexes: [0, 3] }]);
  });

  it.each<[string, AgentStep]>([
    ["approval", tool("bash", {}, { status: "running", approval: { requestId: "r" } })],
    ["open question", tool("ask_user", {}, { status: "running" })],
    ["answered question", tool("ask_user")],
    ["failure", tool("read", {}, { status: "error" })],
    ["non-zero exit", tool("bash", {}, { exitCode: 1 })],
    ["interruption", tool("bash", {}, { status: "interrupted" })],
    ["denial", tool("edit", {}, { allowed: "denied" })],
    ["notice", { type: "notice", text: "Retrying" }],
  ])("keeps a %s in view, in its place", (_, step) => {
    expect(groupSteps([tool("read"), step, tool("read")])).toEqual([
      { kind: "work", indexes: [0] },
      { kind: "step", index: 1 },
      { kind: "work", indexes: [2] },
    ]);
  });

  it("keeps earlier blocks as they were when steps arrive", () => {
    const steps = [tool("read"), text("a"), tool("read")];
    const before = groupSteps(steps);
    expect(groupSteps([...steps, tool("bash"), text("b")]).slice(0, 2)).toEqual(before.slice(0, 2));
  });
});

describe("summarize", () => {
  it("names a lone tool", () => {
    expect(summarize([think, tool("read", { path: "a.ts" })])).toBe("Read a.ts");
    expect(summarize([tool("bash", { command: "npm test\necho" })])).toBe("Ran npm test");
    expect(summarize([tool("grep", { pattern: "x" })])).toBe("Searched for x");
  });

  it("counts, changes first, a file once", () => {
    const steps = [
      tool("read", { path: "a" }),
      tool("read", { path: "a" }),
      tool("read", { path: "b" }),
      tool("bash"),
      tool("bash"),
      tool("edit", { path: "a" }),
      tool("grep"),
      tool("ls"),
    ];
    expect(summarize(steps)).toBe("Edited 1 file · ran 2 commands · read 2 files · searched once · listed 1 folder");
  });

  it("has plurals", () => {
    expect(summarize([tool("write", { path: "a" }), tool("write", { path: "b" }), tool("find"), tool("find"), tool("x"), tool("y")])).toBe(
      "Wrote 2 files · searched 2 times · used 2 tools",
    );
  });

  it("is empty with only thinking", () => {
    expect(summarize([think])).toBe("");
  });
});

describe("liveWords", () => {
  it("says what's going now, then what's done", () => {
    const steps = [tool("read", { path: "a" }), tool("read", { path: "b" }), tool("bash", { command: "ls" }, { status: "running" })];
    expect(liveWords(steps)).toEqual({ now: "Running ls…", done: "Read 2 files" });
  });

  it("covers the gaps between tools", () => {
    expect(liveWords([tool("read", { path: "a" })]).now).toBe("Working…");
    expect(liveWords([tool("read", { path: "a" }), think]).now).toBe("Thinking…");
    expect(liveWords([tool("edit", {}, { status: "pending", args: undefined })]).now).toBe("Editing a file…");
  });
});
