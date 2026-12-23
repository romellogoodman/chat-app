import { describe, expect, it } from "vitest";
import { promptTokens } from "@/lib/compact";
import { projectRoom } from "@/lib/context";
import { MEMORY_MAX_CHARS, memoryBlock, openingMessages, settingsForChat } from "@/lib/memory";
import { DEFAULT_SETTINGS, type Settings } from "@/lib/types";

const settings = (memory?: string): Settings => ({ ...DEFAULT_SETTINGS, systemPrompt: " Be brief. ", memory });

describe("memory", () => {
  it.each([undefined, "", "  \n "])("adds nothing when there's none (%j)", (memory) => {
    expect(memoryBlock(settings(memory))).toBe("");
    expect(openingMessages(settings(memory))).toEqual([{ role: "system", content: "Be brief." }]);
    expect(promptTokens(settings(memory))).toBe(promptTokens(settings()));
  });

  it("follows the system prompt, or stands alone without one", () => {
    const [first, second] = openingMessages(settings("I live in Lisbon."));
    expect(first.content).toBe("Be brief.");
    expect(second.content).toContain("I live in Lisbon.");
    expect(openingMessages({ systemPrompt: "", memory: "x" })).toHaveLength(1);
    expect(openingMessages({ systemPrompt: "" })).toEqual([]);
  });

  it("is left out of incognito chats", () => {
    expect(memoryBlock(settingsForChat(settings("secret"), true))).toBe("");
    expect(memoryBlock(settingsForChat(settings("secret"), false))).toContain("secret");
    expect(memoryBlock(settingsForChat(settings("secret"), undefined))).toContain("secret");
  });

  it("is cut at its limit, however it got there", () => {
    const block = memoryBlock(settings("a".repeat(MEMORY_MAX_CHARS * 3)));
    expect(block.length).toBeLessThan(MEMORY_MAX_CHARS + 100);
  });

  it("counts against the room a project gets, and leaves a small window most of it", () => {
    const full = settings("a".repeat(MEMORY_MAX_CHARS));
    const cost = promptTokens(full) - promptTokens(settings());
    expect(cost).toBeGreaterThan(MEMORY_MAX_CHARS / 4);
    expect(cost).toBeLessThan(4096 / 7);
    expect(projectRoom(4096, promptTokens(full))).toBe(projectRoom(4096, promptTokens(settings())) - cost);
  });
});
