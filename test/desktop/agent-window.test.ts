// Room on small models: the compaction settings, answer length and window desktop/lib/agent.mjs
// gives pi for a model's context window.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

type Budget = { reserveTokens: number; keepRecentTokens: number; maxTokens: number };
const { contextBudget, writeModelsConfig } = (await import("../../desktop/lib/agent.mjs")) as unknown as {
  contextBudget(window: number): Budget;
  writeModelsConfig(dir: string, model: object): unknown;
};

describe("contextBudget", () => {
  const windows = [4096, 6000, 8192, 12288, 16384, 24576, 32768, 40000, 65536, 100_000, 131_072, 200_000];

  it.each(windows)("leaves a %d window somewhere to work", (window) => {
    const { reserveTokens, keepRecentTokens, maxTokens } = contextBudget(window);
    const threshold = window - reserveTokens;
    expect(threshold).toBeGreaterThan(0);
    // What compaction keeps is well under where it starts, or it would start again at once.
    expect(keepRecentTokens).toBeLessThanOrEqual(threshold / 2);
    expect(keepRecentTokens).toBeGreaterThan(0);
    expect(maxTokens).toBeGreaterThanOrEqual(1024);
    expect(maxTokens).toBeLessThanOrEqual(reserveTokens);
  });

  it.each([100_000, 131_072, 200_000])("leaves a %d window as pi and Chat had it", (window) => {
    expect(contextBudget(window)).toEqual({ reserveTokens: 16384, keepRecentTokens: 20000, maxTokens: 8192 });
  });
});

describe("writeModelsConfig", () => {
  let dir: string;
  beforeEach(() => void (dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-app-budget-"))));
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const read = (name: string) => JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
  const model = { baseUrl: "http://127.0.0.1:1/v1", model: "org/small", contextWindow: 8192 };

  const written = () => ({
    ...read("models.json").providers.chat.models[0],
    ...read("settings.json").compaction.modelOverrides["chat/org/small"],
  });

  // pi asks for at most window − prompt − 4096 tokens, so a small window is given to it 4096 larger;
  // the reserve grows by as much, which leaves compaction starting where it would have.
  it.each([4096, 8192, 16384, 32767])("cancels pi's margin on a %d window without moving where compaction starts", (window) => {
    writeModelsConfig(dir, { ...model, contextWindow: window });
    const budget = contextBudget(window);
    expect(written()).toMatchObject({ contextWindow: window + 4096, maxTokens: budget.maxTokens });
    expect(written().contextWindow - written().reserveTokens).toBe(window - budget.reserveTokens);
    expect(written().keepRecentTokens).toBe(budget.keepRecentTokens);
  });

  it.each([32768, 200_000])("gives pi a %d window as it is", (window) => {
    writeModelsConfig(dir, { ...model, contextWindow: window });
    expect(written()).toMatchObject({ contextWindow: window, ...contextBudget(window) });
  });

  it("keeps whatever else is in pi's settings", () => {
    const other = { reserveTokens: 1, keepRecentTokens: 2 };
    fs.writeFileSync(
      path.join(dir, "settings.json"),
      JSON.stringify({ theme: "x", compaction: { enabled: true, modelOverrides: { "chat/other": other } } }),
    );
    writeModelsConfig(dir, model);
    const settings = read("settings.json");
    expect(settings.theme).toBe("x");
    expect(settings.compaction.enabled).toBe(true);
    expect(settings.compaction.modelOverrides["chat/other"]).toEqual(other);
    expect(settings.compaction.modelOverrides["chat/org/small"].reserveTokens).toBe(6144);
  });
});
