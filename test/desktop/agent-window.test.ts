// Room on small models: the compaction settings and answer length desktop/lib/agent.mjs gives pi
// for a model's context window, and chat-gate's floor under the length pi then asks for.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Budget = { reserveTokens: number; keepRecentTokens: number; maxTokens: number };
const { contextBudget, writeModelsConfig } = (await import("../../desktop/lib/agent.mjs")) as unknown as {
  contextBudget(window: number): Budget;
  writeModelsConfig(dir: string, model: object): unknown;
};

// The gate runs inside pi, which supplies this package; here nothing needs it.
vi.mock("@earendil-works/pi-coding-agent", () => ({ createBashToolDefinition: () => ({}) }));
const gatePath = "../../desktop/agent/chat-gate";
const { answerRoom } = (await import(/* @vite-ignore */ gatePath)) as {
  answerRoom(payload: object, model: { contextWindow: number; maxTokens: number }): object | undefined;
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

  it("scales the answer length and writes the model's compaction settings", () => {
    writeModelsConfig(dir, model);
    expect(read("models.json").providers.chat.models[0].maxTokens).toBe(2048);
    expect(read("settings.json").compaction.modelOverrides["chat/org/small"]).toEqual({ reserveTokens: 2048, keepRecentTokens: 2457 });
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
    expect(settings.compaction.modelOverrides["chat/org/small"].reserveTokens).toBe(2048);
  });
});

describe("answerRoom", () => {
  const small = { contextWindow: 8192, maxTokens: 2048 };

  it("raises what pi's fixed margin squeezed on a small window", () => {
    expect(answerRoom({ model: "m", max_completion_tokens: 1 }, small)).toEqual({ model: "m", max_completion_tokens: 2048 });
    expect(answerRoom({ max_tokens: 12 }, small)).toEqual({ max_tokens: 2048 });
  });

  it("leaves enough room, big windows and requests without a limit alone", () => {
    expect(answerRoom({ max_completion_tokens: 2463 }, small)).toBeUndefined();
    expect(answerRoom({ max_completion_tokens: 1 }, { contextWindow: 200_000, maxTokens: 8192 })).toBeUndefined();
    expect(answerRoom({ messages: [] }, small)).toBeUndefined();
  });
});
