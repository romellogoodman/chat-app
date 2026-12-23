// Choosing a first model: when there's none, which local servers answer (a stand-in for the model
// list, so nothing here touches a real server), and what a choice saves.
import { describe, expect, it } from "vitest";
import { addressFrom, chosenSettings, offered, scanLocal } from "@/lib/first-model";
import { cantReach, checkProblem, noLocalServer, noModelsOn, serverError } from "@/lib/messages";
import { DEFAULT_SETTINGS, type Settings } from "@/lib/types";
import { needsFirstModel } from "@/lib/types";

const settings = (patch: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, ...patch });

describe("needsFirstModel", () => {
  it("is true only when a model is needed and none is chosen", () => {
    expect(needsFirstModel(settings())).toBe(true);
    expect(needsFirstModel(settings({ model: "llama3.2" }))).toBe(false); // server down or not
    expect(needsFirstModel(settings({ provider: "lmstudio" }))).toBe(false); // uses the loaded one
    expect(needsFirstModel(settings({ provider: "openai" }))).toBe(true);
  });
});

describe("scanLocal", () => {
  it("returns the servers that answer, at the addresses last used, without their embedding models", async () => {
    const asked: string[] = [];
    const found = await scanLocal(
      settings({ providers: { lmstudio: { baseUrl: "http://localhost:4321/v1", apiKey: "", model: "" } } }),
      async (s) => {
        asked.push(`${s.provider} ${s.baseUrl}`);
        if (s.provider === "llamacpp") throw new Error("nothing there");
        return s.provider === "ollama" ? [{ id: "nomic-embed-text" }] : [{ id: "b" }, { id: "a", loaded: true }];
      },
    );
    expect(asked).toEqual([
      "ollama http://localhost:11434/v1",
      "lmstudio http://localhost:4321/v1",
      "llamacpp http://localhost:8080/v1",
    ]);
    expect(found.map((f) => [f.id, f.models.map((m) => m.id)])).toEqual([
      ["ollama", []],
      ["lmstudio", ["a", "b"]],
    ]);
  });

  it("gives up on a server that never answers", async () => {
    const found = await scanLocal(settings(), () => new Promise(() => {}), 10);
    expect(found).toEqual([]);
  });

  it("never sends another provider's key to a local server", async () => {
    const keys: string[] = [];
    await scanLocal(settings({ provider: "openai", apiKey: "test-key", baseUrl: "https://api.openai.com/v1" }), async (s) => {
      keys.push(s.apiKey);
      return [];
    });
    expect(keys).toEqual(["", "", ""]);
  });
});

describe("chosenSettings", () => {
  it("keeps what the provider left behind had", () => {
    const patch = chosenSettings(settings({ baseUrl: "http://localhost:9/v1" }), "openai", {
      baseUrl: "https://api.openai.com/v1",
      apiKey: "test-key",
      model: "gpt",
    });
    expect(patch).toMatchObject({ provider: "openai", apiKey: "test-key", model: "gpt" });
    expect(patch.providers?.ollama).toEqual({ baseUrl: "http://localhost:9/v1", apiKey: "", model: "" });
  });
});

describe("addressFrom", () => {
  it("completes what people type", () => {
    expect(addressFrom("localhost:9000")).toBe("http://localhost:9000/v1");
    expect(addressFrom("192.168.1.4:8000/v1/")).toBe("http://192.168.1.4:8000/v1");
    expect(addressFrom("studio.local:1234")).toBe("http://studio.local:1234/v1");
    expect(addressFrom("api.example.com/openai/v1")).toBe("https://api.example.com/openai/v1");
  });
  it("refuses what isn't an address", () => {
    for (const typed of ["", "  ", "my server", "ftp://x", "http://"]) expect(addressFrom(typed)).toBeNull();
  });
});

describe("offered", () => {
  it("puts models in memory first", () => {
    expect(offered([{ id: "a" }, { id: "b", loaded: true }]).map((m) => m.id)).toEqual(["b", "a"]);
  });
});

describe("sentences", () => {
  const at = { name: "OpenAI", custom: false, baseUrl: "https://api.openai.com/v1", hasKey: true, browser: false };
  it("says a key was refused without sending anyone to Settings", () => {
    expect(checkProblem(serverError(401, "Incorrect API key"), at)).toBe(
      "OpenAI didn't accept that key. Check it and try again. The server said: Incorrect API key",
    );
    expect(checkProblem(serverError(403, "", "Anthropic"), { ...at, name: "Anthropic" })).toBe(
      "Anthropic didn't accept that key. Check it and try again.",
    );
    expect(checkProblem(serverError(401), { ...at, custom: true, hasKey: false })).toBe(
      "The server asks for an API key. Add it, then try again.",
    );
  });
  it("says what to check when nothing answers", () => {
    const custom = { ...at, custom: true, baseUrl: "http://localhost:1/v1" };
    expect(checkProblem(cantReach(custom.baseUrl), custom)).toBe(
      "Chat couldn't reach a server at http://localhost:1/v1. Check the address, and that the server is running.",
    );
    expect(checkProblem(cantReach(at.baseUrl), at)).toBe("Chat couldn't reach OpenAI. Check your internet connection, then try again.");
  });
  it("names what to do about no server or no models", () => {
    expect(noLocalServer()).toContain("Install Ollama");
    expect(noLocalServer("https://chat.example")).toContain("OLLAMA_ORIGINS=https://chat.example");
    expect(noModelsOn("ollama", "Ollama")).toContain("ollama pull");
  });
});
