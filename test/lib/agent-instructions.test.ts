import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS, type Chat } from "@/lib/types";

const state = vi.hoisted(() => ({ settings: {} as Record<string, unknown>, projects: [] as unknown[] }));
vi.mock("@/lib/store", () => ({ getState: () => state, actions: {}, uid: () => "id" }));

import { instructionsFor } from "@/lib/agent";

const chat = (over: Partial<Chat> = {}) => ({ id: "c", title: "t", messages: [], createdAt: 1, updatedAt: 1, projectId: "p", ...over }) as Chat;

describe("what an agent chat is told", () => {
  state.projects = [{ id: "p", name: "Site", instructions: "Use tabs." }];

  it("is the same as before without a memory", () => {
    state.settings = { ...DEFAULT_SETTINGS, systemPrompt: "Be brief." };
    expect(instructionsFor(chat())).toBe("Be brief.\n\nProject: Site\n\nUse tabs.");
  });

  it("has the memory between the system prompt and the project", () => {
    state.settings = { ...DEFAULT_SETTINGS, systemPrompt: "Be brief.", memory: "I live in Lisbon." };
    expect(instructionsFor(chat())).toBe(
      "Be brief.\n\nWhat the person you're talking with wrote about themselves:\n\nI live in Lisbon.\n\nProject: Site\n\nUse tabs.",
    );
    expect(instructionsFor(chat({ private: true }))).not.toContain("Lisbon");
  });
});
