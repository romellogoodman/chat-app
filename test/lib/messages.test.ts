import { afterEach, describe, expect, it, vi } from "vitest";
import { bridgeText, cantReach, clip, fetchFailure, serverError, withDetails, withSaid } from "@/lib/messages";
import { chatModels, errorText, joinUrl, authHeaders, loadedUrl, parseLoaded, parseModels, withLoaded } from "@/lib/openai";

describe("messages", () => {
  it("clip folds whitespace and cuts long text with an ellipsis", () => {
    expect(clip("  a \n\n b  ")).toBe("a b");
    expect(clip("abcdef   ghij", 7)).toBe("abcdef…");
    expect(clip("x".repeat(300))).toBe("x".repeat(300));
    expect(clip("x".repeat(301))).toBe("x".repeat(300) + "…");
  });

  it("withSaid adds the server's words only when it gave some", () => {
    expect(withSaid("It broke.")).toBe("It broke.");
    expect(withSaid("It broke.", "   ")).toBe("It broke.");
    expect(withSaid("It broke.", "out of\nmemory")).toBe("It broke. The server said: out of memory");
  });

  it("withDetails puts raw text on its own line, cut at 600", () => {
    expect(withDetails("Failed.", null)).toBe("Failed.");
    expect(withDetails("Failed.", " exit 1 ")).toBe("Failed.\nDetails: exit 1");
    expect(withDetails("Failed.", "y".repeat(700))).toBe(`Failed.\nDetails: ${"y".repeat(600)}…`);
  });

  it("bridgeText strips Electron's wrapper from errors", () => {
    expect(bridgeText(new Error("Error invoking remote method 'db:save': Error: disk full"))).toBe("disk full");
    expect(bridgeText(new Error("Error invoking remote method 'x': plain"))).toBe("plain");
    expect(bridgeText("just text")).toBe("just text");
  });

  it("fetchFailure tells a timeout from nothing answering", () => {
    expect(fetchFailure(Object.assign(new Error("x"), { name: "TimeoutError" }))).toBe("timeout");
    expect(fetchFailure(new Error("The operation timed out."))).toBe("timeout");
    expect(fetchFailure(new TypeError("fetch failed"))).toBe("down");
  });

  it("cantReach says what to check for each way of failing", () => {
    const at = "http://localhost:11434/v1";
    expect(cantReach(at)).toMatch(/at http:\/\/localhost:11434\/v1: it isn't answering/);
    expect(cantReach(at, "timeout")).toMatch(/took too long/);
    expect(cantReach(at, "browser", "ollama")).toMatch(/OLLAMA_ORIGINS set to this site\.$/);
    expect(cantReach(at, "browser", "lmstudio")).toMatch(/turn on CORS in LM Studio/);
    expect(cantReach(at, "browser")).toMatch(/Ollama: OLLAMA_ORIGINS; LM Studio: turn on CORS/);
  });

  describe("serverError", () => {
    it.each([
      [401, "", "The model server didn't accept the API key. Check it, or add one, in Settings › Model."],
      [403, "", "The model server refused this request: the API key may be wrong, or not allowed to do this. Check it in Settings › Model."],
      [429, "slow down", "The model server is limiting how often you can send. Wait a moment, then try again. The server said: slow down"],
      [400, "This model's maximum context length is 8192 tokens", "This conversation is too long for the model. Start a new chat, or choose a larger Context length in Settings › Model. The server said: This model's maximum context length is 8192 tokens"],
      [413, "Request too large", "This conversation is too long for the model. Start a new chat, or choose a larger Context length in Settings › Model. The server said: Request too large"],
      [404, 'model "llama9" not found, try pulling it first', "The model server doesn't have that model. Choose another from the model menu in the message box. The server said: model \"llama9\" not found, try pulling it first"],
      [400, "No models loaded. Please load a model", "The model server doesn't have that model. Choose another from the model menu in the message box. The server said: No models loaded. Please load a model"],
      [404, "", "The model server couldn't find what Chat asked for. Check the model in the model menu, and the address in Settings › Model."],
      [502, "upstream", "The model server had a problem of its own. Try again in a moment. The server said: upstream"],
      [418, "", "The model server refused the request."],
    ])("%i %j", (status, said, out) => expect(serverError(status, said)).toBe(out));

    it("names Anthropic and its key", () => {
      expect(serverError(401, "", "Anthropic")).toBe("Anthropic didn't accept your Anthropic API key. Check it, or add one, in Settings › Model.");
    });

    it("doesn't call an unknown model 'too long' even though it mentions tokens", () => {
      expect(serverError(400, "model_not_found: max tokens")).toMatch(/doesn't have that model/);
    });
  });
});

describe("openai wire format", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("joins a base URL and a path with one slash", () => {
    expect(joinUrl("http://x/v1///", "/models")).toBe("http://x/v1/models");
    expect(authHeaders("")).toEqual({});
    expect(authHeaders("sk-1")).toEqual({ Authorization: "Bearer sk-1" });
  });

  it("parses model lists from either shape, with context lengths under any of their names", () => {
    expect(
      parseModels({
        data: [
          { id: "b", context_length: 128000 },
          { id: "a", max_model_len: 32768.7 },
          { id: "c", context_window: -1 },
          { name: "d" },
          { id: "" },
        ],
      }),
    ).toEqual([{ id: "a", context: 32768 }, { id: "b", context: 128000 }, { id: "c" }, { id: "d" }]);
    expect(parseModels({ models: [{ name: "llama3:8b" }] })).toEqual([{ id: "llama3:8b" }]);
    expect(parseModels({ error: "nope" })).toEqual([]);
    expect(parseModels(null)).toEqual([]);
  });

  it("leaves embedding models out of the chat list", () => {
    expect(chatModels([{ id: "nomic-embed-text" }, { id: "qwen3" }, { id: "text-EMBEDDING-3" }])).toEqual([{ id: "qwen3" }]);
  });

  it("knows where LM Studio and Ollama say what's loaded", () => {
    expect(loadedUrl("lmstudio", "http://localhost:1234/v1")).toBe("http://localhost:1234/api/v0/models");
    expect(loadedUrl("ollama", "http://127.0.0.1:11434/v1")).toBe("http://127.0.0.1:11434/api/ps");
    expect(loadedUrl("openai", "https://api.openai.com/v1")).toBeNull();
    expect(loadedUrl("ollama", "not a url")).toBeNull();
  });

  it("reads loaded models from LM Studio and Ollama", () => {
    expect(
      parseLoaded({ data: [{ id: "a", state: "loaded", loaded_context_length: 4096 }, { id: "b", state: "not-loaded" }] }),
    ).toEqual([{ id: "a", context: 4096 }]);
    expect(parseLoaded({ models: [{ name: "n", model: "llama3:8b", context_length: 8192 }, { name: "" }] })).toEqual([
      { id: "llama3:8b", context: 8192 },
    ]);
    expect(parseLoaded("nonsense")).toEqual([]);
  });

  it("marks loaded models, and leaves the list alone when the server doesn't answer", async () => {
    const models = [{ id: "a", context: 1000 }, { id: "b" }];
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ models: [{ model: "a", context_length: 4096 }, { model: "b" }] })));
    expect(await withLoaded(models, "ollama", "http://localhost:11434/v1")).toEqual([
      { id: "a", context: 4096, loaded: true },
      { id: "b", loaded: true },
    ]);
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    expect(await withLoaded(models, "ollama", "http://localhost:11434/v1")).toBe(models);
    expect(await withLoaded(models, "openai", "https://api.openai.com/v1")).toBe(models);
  });

  it("errorText reads the server's own message from JSON, plain text, but not an HTML page", async () => {
    const res = (body: string, status: number) => new Response(body, { status });
    expect(await errorText(res(JSON.stringify({ error: { message: "Invalid API key" } }), 401))).toBe(
      "The model server didn't accept the API key. Check it, or add one, in Settings › Model. The server said: Invalid API key",
    );
    expect(await errorText(res(JSON.stringify({ error: "model 'x' not found" }), 404))).toMatch(/doesn't have that model.*said: model 'x' not found/);
    expect(await errorText(res(JSON.stringify({ error: { code: 1 } }), 500))).toMatch(/said: \{"code":1\}$/);
    expect(await errorText(res("Bad Gateway", 502))).toMatch(/said: Bad Gateway$/);
    expect(await errorText(res("<html><body>502</body></html>", 502))).toBe("The model server had a problem of its own. Try again in a moment.");
  });
});
