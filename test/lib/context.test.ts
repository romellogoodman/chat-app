import { describe, expect, it, vi } from "vitest";
import {
  contextLength,
  DEFAULT_CONTEXT_TOKENS,
  estimateTokens,
  modelLimitsVersion,
  listRoom,
  noteModelLimits,
  planContext,
  projectRoom,
  replyRoom,
  reportedContextLength,
  shortTokens,
  subscribeModelLimits,
  type ContextSource,
} from "@/lib/context";

// Each test uses its own server address: the reported limits are kept in the module.
let port = 4000;
const server = () => ({ provider: "lmstudio" as const, baseUrl: `http://localhost:${port++}/v1` });

describe("contextLength", () => {
  it("falls back to 8192 with nothing set or reported", () => {
    expect(DEFAULT_CONTEXT_TOKENS).toBe(8192);
    expect(contextLength({ ...server(), model: "qwen3" })).toBe(8192);
    expect(contextLength({ ...server(), model: "", contextLengths: { other: 4096 } })).toBe(8192);
  });

  it("uses what the server reports, when Settings has nothing", () => {
    const s = server();
    noteModelLimits(s, [{ id: "qwen3", context: 32768 }, { id: "tiny" }]);
    expect(contextLength({ ...s, model: "qwen3" })).toBe(32768);
    expect(contextLength({ ...s, model: "tiny" })).toBe(8192);
    // Trailing slashes on the address don't matter.
    expect(reportedContextLength({ ...s, baseUrl: s.baseUrl + "//", model: "qwen3" })).toBe(32768);
  });

  it("prefers the Settings value, per model, with '*' for the loaded model", () => {
    const s = server();
    noteModelLimits(s, [{ id: "qwen3", context: 32768 }]);
    expect(contextLength({ ...s, model: "qwen3", contextLengths: { qwen3: 4096 } })).toBe(4096);
    expect(contextLength({ ...s, model: "", contextLengths: { "*": 16384 } })).toBe(16384);
  });

  it("with no model chosen, takes the smallest limit among loaded models", () => {
    const s = server();
    noteModelLimits(s, [
      { id: "a", loaded: true, context: 16384 },
      { id: "b", loaded: true, context: 8000 },
      { id: "c", loaded: false, context: 4000 },
    ]);
    expect(contextLength({ ...s, model: "" })).toBe(8000);
  });

  it("forgets a model the server stops reporting, and tells subscribers only on change", () => {
    const s = server();
    const listener = vi.fn();
    const stop = subscribeModelLimits(listener);
    noteModelLimits(s, [{ id: "a", context: 1000 }]);
    const v = modelLimitsVersion();
    noteModelLimits(s, [{ id: "a", context: 1000 }]);
    expect(modelLimitsVersion()).toBe(v);
    expect(listener).toHaveBeenCalledTimes(1);
    noteModelLimits(s, []);
    expect(reportedContextLength({ ...s, model: "a" })).toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    noteModelLimits(s, [{ id: "a", context: 1 }]);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("doesn't let one server's list touch another's", () => {
    const a = server();
    const b = server();
    noteModelLimits(a, [{ id: "m", context: 1000 }]);
    noteModelLimits(b, []);
    expect(reportedContextLength({ ...a, model: "m" })).toBe(1000);
  });
});

describe("token arithmetic", () => {
  it("estimates a token per four characters, rounding up", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcd")).toBe(1);
    expect(estimateTokens("abcde")).toBe(2);
  });

  it("keeps a quarter of the context for the reply, at most 2048", () => {
    expect(replyRoom(4096)).toBe(1024);
    expect(replyRoom(8192)).toBe(2048);
    expect(replyRoom(131072)).toBe(2048);
  });

  it.each([
    [512, "512"],
    [999, "999"],
    [1500, "1.5k"],
    [5200, "5.2k"],
    [12_345, "12k"],
    [8192, "8k"],
    [131072, "128k"],
    [1048576, "1M"],
    [2000, "2k"],
  ])("shortTokens(%i) is %s", (n, s) => expect(shortTokens(n)).toBe(s));
});

const src = (name: string, text: string | null, pinned = true, size = text?.length ?? 100): ContextSource => ({
  name,
  size,
  pinned,
  load: async () => text,
});

describe("planContext", () => {
  it("sends nothing for a project with no instructions and no files", async () => {
    const plan = await planContext({ name: "Empty", instructions: "  ", sources: [], budget: 1000 });
    expect(plan.text).toBe("");
    expect(plan.tokens).toBe(0);
    expect(plan.instructionsTokens).toBe(0);
  });

  it("sends instructions, then pinned files smallest first, then the rest by name", async () => {
    const plan = await planContext({
      name: "Book",
      instructions: " Plain words. ",
      sources: [src("big.md", "b".repeat(400)), src("small.md", "s"), src("other.md", "never loaded", false, 2048)],
      budget: 10_000,
    });
    expect(plan.text.startsWith("Project: Book\n\nPlain words.\n\nProject files:")).toBe(true);
    expect(plan.text.indexOf('<file name="small.md">')).toBeLessThan(plan.text.indexOf('<file name="big.md">'));
    expect(plan.text).toContain("Other files in this project (not included; ask for one by name if you need it):\n- other.md (2 KB)");
    expect(plan.sent).toEqual(["small.md", "big.md"]);
    expect(plan.left).toEqual(["other.md"]);
    expect(plan.items.map((i) => i.status)).toEqual(["sent", "sent", "listed"]);
    expect(plan.tokens).toBeLessThanOrEqual(plan.budget);
  });

  it("cuts a long pinned file at 32,000 characters and says so", async () => {
    const plan = await planContext({ name: "P", instructions: "", sources: [src("log.txt", "x".repeat(40_000))], budget: 100_000 });
    expect(plan.text).toContain('<file name="log.txt" truncated="true">');
    expect(plan.text).toContain("x".repeat(32_000) + "\n[… truncated]");
    expect(plan.text).not.toContain("x".repeat(32_001));
  });

  it("leaves out pinned files past the budget, and lists them by name instead", async () => {
    const plan = await planContext({
      name: "P",
      instructions: "",
      sources: [src("a.txt", "a".repeat(200)), src("b.txt", "b".repeat(2000))],
      budget: 120,
    });
    expect(plan.sent).toEqual(["a.txt"]);
    expect(plan.left).toEqual(["b.txt"]);
    expect(plan.items[1]).toMatchObject({ status: "listed", tokens: 500 });
    expect(plan.tokens).toBeLessThanOrEqual(120);
  });

  it("marks a pinned file it can't read, and doesn't count it as out of room", async () => {
    const plan = await planContext({ name: "P", instructions: "", sources: [src("gone.md", null, true, 10)], budget: 1000 });
    expect(plan.items[0]).toMatchObject({ status: "listed", unreadable: true });
    expect(plan.left).toEqual(["gone.md"]);
  });

  it("says how many names didn't fit", async () => {
    const sources = Array.from({ length: 50 }, (_, i) => src(`file-${i}.md`, "", false, 10));
    const plan = await planContext({ name: "P", instructions: "", sources, budget: 60 });
    expect(plan.unlisted).toBeGreaterThan(0);
    expect(plan.text).toContain(`- … and ${plan.unlisted} more`);
    expect(plan.items.filter((i) => i.status === "left")).toHaveLength(plan.unlisted);
  });
});

describe("planContext budget", () => {
  it("never plans more tokens than the budget, counting the '… and N more' line", async () => {
    const sources = Array.from({ length: 50 }, (_, i) => src(`file-${i}.md`, "", false, 10));
    const plan = await planContext({ name: "P", instructions: "", sources, budget: 30 });
    expect(plan.tokens).toBeLessThanOrEqual(30);
  });
});

describe("the project's share of the window", () => {
  it.each([4096, 8192, 32768])("leaves a quarter of %i for the conversation", (context) => {
    expect(context - replyRoom(context) - projectRoom(context, 100) - 100).toBe(context / 4);
  });

  it("keeps the list of names to its own share, and says how many are missing", async () => {
    const sources = Array.from({ length: 500 }, (_, i) => src(`file-${i}.md`, "", false, 10));
    const plan = await planContext({ name: "P", instructions: "", sources, budget: 10_000, listBudget: listRoom(4096) });
    expect(plan.tokens).toBeLessThanOrEqual(listRoom(4096) + 10);
    expect(plan.unlisted).toBeGreaterThan(400);
    expect(plan.text).toContain(`- … and ${plan.unlisted} more`);
  });

  it("gives pinned files their room before names, and names a left-out pinned file first", async () => {
    const others = Array.from({ length: 100 }, (_, i) => src(`file-${i}.md`, "", false, 10));
    const sources = [...others, src("fits.md", "a".repeat(2000)), src("huge.md", "b".repeat(9000))];
    const plan = await planContext({ name: "P", instructions: "", sources, budget: 700, listBudget: 100 });
    expect(plan.sent).toEqual(["fits.md"]);
    expect(plan.text).toContain("if you need it):\n- huge.md");
    expect(plan.tokens).toBeLessThanOrEqual(700);
  });
});
