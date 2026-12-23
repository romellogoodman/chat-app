import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/attachments";
import { DEFAULT_SETTINGS, type Settings } from "@/lib/types";

// The model call: each test says what the "model" answers, and sees what it was sent.
const streamChat = vi.fn();
vi.mock("@/lib/client", () => ({ streamChat: (...args: unknown[]) => streamChat(...args) }));

const {
  afterSummary,
  conversationTokens,
  cutIndex,
  messageTokens,
  promptTokens,
  sendable,
  summarize,
  summaryRoom,
  summaryText,
} = await import("@/lib/compact");
const { JSON_PROMPT, TOOLS_PROMPT } = await import("@/lib/gen-ui/tools");
const { msg, picture, pngDataUrl } = await import("../helpers");

beforeEach(() => {
  streamChat.mockReset();
});

describe("what goes to the model", () => {
  it("leaves out replies that failed with nothing written", () => {
    const ok = msg({ role: "user", content: "hi" });
    const failedEmpty = msg({ role: "assistant", content: "", error: "down" });
    const failedPartway = msg({ role: "assistant", content: "Half a rep", error: "cut off" });
    expect(sendable([ok, failedEmpty, failedPartway])).toEqual([ok, failedPartway]);
  });

  it("sends the summary and the messages after the one it covers", () => {
    const m = [msg({ role: "user", content: "1" }), msg({ role: "assistant", content: "2" }), msg({ role: "user", content: "3" })];
    const summary = { text: "Earlier stuff", upTo: m[1].id, at: 1 };
    expect(afterSummary({ messages: m, summary })).toEqual({ summary, messages: [m[2]] });
  });

  it("sends every message when there's no summary, or its last message is gone", () => {
    const m = [msg({ role: "user", content: "1" }), msg({ role: "assistant", content: "2" })];
    expect(afterSummary({ messages: m })).toEqual({ messages: m });
    expect(afterSummary({ messages: m, summary: { text: "x", upTo: "deleted", at: 1 } })).toEqual({ messages: m });
  });

  it("prefixes the summary so the model knows those messages are gone", () => {
    expect(summaryText("Notes")).toMatch(/^Summary of the earlier part of this conversation[^]*\n\nNotes$/);
  });
});

describe("counting tokens", () => {
  it("counts a message's text, a little overhead and each picture", () => {
    expect(messageTokens({ content: "abcdefgh" })).toBe(2 + 4);
    expect(messageTokens({ content: "", images: ["a", "b"] })).toBe(4 + 2 * 768);
  });

  it("counts the system prompt and the widget prompt for the mode", () => {
    const base: Pick<Settings, "systemPrompt" | "interactive" | "provider"> = { systemPrompt: "  abcd  ", interactive: "off", provider: "ollama" };
    expect(promptTokens(base)).toBe(1);
    expect(promptTokens({ ...base, interactive: "json" })).toBe(1 + Math.ceil(JSON_PROMPT.length / 4));
    expect(promptTokens({ ...base, interactive: "tools" })).toBe(1 + Math.ceil(TOOLS_PROMPT.length / 4));
    // Anthropic takes widgets the Inline JSON way even in Tools mode.
    expect(promptTokens({ ...base, interactive: "tools", provider: "anthropic" })).toBe(1 + Math.ceil(JSON_PROMPT.length / 4));
  });

  it("counts the conversation from the summary on, attachments included", () => {
    const m = [
      msg({ role: "user", content: "x".repeat(400) }),
      msg({ role: "assistant", content: "y".repeat(40) }),
      msg({
        role: "user",
        content: "z".repeat(8),
        attachments: [picture(pngDataUrl()), { id: "t", name: "a.md", kind: "text", mime: "text/markdown", size: 4, text: "abcd" }],
      }),
    ];
    const whole = conversationTokens({ messages: m });
    expect(whole).toBe(100 + 4 + (10 + 4) + (Math.ceil((8 + 4 + 4 + 40) / 4) + 4 + 768));
    const summary = { text: "s", upTo: m[0].id, at: 1 };
    expect(conversationTokens({ messages: m, summary })).toBe(
      Math.ceil(summaryText("s").length / 4) + 4 + (10 + 4) + (Math.ceil(56 / 4) + 4 + 768),
    );
  });
});

describe("cutIndex: what gets summarized and what stays", () => {
  const roles = (...r: string[]) => r.map((role) => ({ role }));

  it("keeps the newest messages that fit in half the room, starting at one of the person's", () => {
    const messages = roles("user", "assistant", "user", "assistant", "user", "assistant", "user");
    const tokens = [100, 100, 100, 100, 100, 100, 100];
    // Half of 700 is 350: the last three fit (300), the fourth wouldn't.
    const cut = cutIndex(messages, tokens, 0, 700);
    expect(cut).toBe(4);
    expect(messages[cut].role).toBe("user");
  });

  it("moves the cut forward to a message of the person's", () => {
    const messages = roles("user", "assistant", "user", "assistant", "user");
    // The last two fit in half of 450: the cut lands on an assistant reply, so it moves on.
    expect(cutIndex(messages, [100, 100, 100, 100, 100], 0, 450)).toBe(4);
  });

  it("always keeps the newest message, even when it alone is over the room", () => {
    const messages = roles("user", "assistant", "user");
    expect(cutIndex(messages, [10, 10, 10_000], 0, 100)).toBe(2);
  });

  it("returns `from` when there's nothing older to summarize", () => {
    expect(cutIndex(roles("user"), [10_000], 0, 100)).toBe(0);
    expect(cutIndex(roles("user", "assistant", "user"), [1, 1, 1], 2, 100)).toBe(2);
  });

  it("starts after an earlier summary", () => {
    const messages = roles("user", "assistant", "user", "assistant", "user", "assistant", "user");
    const cut = cutIndex(messages, [1000, 1000, 100, 100, 100, 100, 100], 2, 300);
    expect(cut).toBe(6);
  });

  it("asks for a summary of a quarter of the room, between 120 and 1200 tokens", () => {
    expect(summaryRoom(100)).toBe(120);
    expect(summaryRoom(2000)).toBe(500);
    expect(summaryRoom(100_000)).toBe(1200);
  });
});

describe("summarize", () => {
  const settings: Settings = { ...DEFAULT_SETTINGS, model: "qwen3", systemPrompt: "You are a pirate.", interactive: "tools" };
  const old: ChatMessage[] = [
    { role: "user", content: "My name is Ada.", images: ["data:image/png;base64,AA"] },
    { role: "assistant", content: "Hi Ada." },
  ];

  it("asks the same model, in plain text, without the person's system prompt", async () => {
    streamChat.mockImplementation(async (_s, _m, onUpdate) => onUpdate({ content: "  Ada introduced herself.  ", reasoning: "" }));
    const text = await summarize({ settings, previous: "Before: hello", old, maxTokens: 300, context: 8192, signal: new AbortController().signal });
    expect(text).toBe("Ada introduced herself.");

    const [sentSettings, messages] = streamChat.mock.calls[0];
    expect(sentSettings).toMatchObject({ model: "qwen3", interactive: "off" });
    expect(messages).toHaveLength(2);
    expect(messages[0].role).toBe("system");
    expect(JSON.stringify(messages)).not.toContain("pirate");
    const body: string = messages[1].content;
    expect(body).toContain("at most 210 words");
    expect(body).toContain("<earlier-summary>\nBefore: hello\n</earlier-summary>");
    expect(body).toContain("<conversation>\nPerson: My name is Ada.\n[a picture]\n\nAssistant: Hi Ada.\n</conversation>");
  });

  it("throws when the summary comes back empty, so the send goes on as before", async () => {
    streamChat.mockImplementation(async (_s, _m, onUpdate) => onUpdate({ content: "   ", reasoning: "" }));
    await expect(summarize({ settings, old, maxTokens: 300, context: 8192, signal: new AbortController().signal })).rejects.toThrow(
      "The summary came back empty.",
    );
  });

  it("passes on a failed request", async () => {
    streamChat.mockRejectedValue(new Error("server down"));
    await expect(summarize({ settings, old, maxTokens: 300, context: 8192, signal: new AbortController().signal })).rejects.toThrow(
      "server down",
    );
  });

  it("keeps the start of a summary that ran long", async () => {
    streamChat.mockImplementation(async (_s, _m, onUpdate) => onUpdate({ content: "w".repeat(5000), reasoning: "" }));
    const text = await summarize({ settings, old, maxTokens: 200, context: 8192, signal: new AbortController().signal });
    expect(text).toBe("w".repeat(1600) + "\n[…]");
  });

  it("shortens the longest turns, keeping both ends, so the request fits the context", async () => {
    streamChat.mockImplementation(async (_s, _m, onUpdate) => onUpdate({ content: "ok", reasoning: "" }));
    const long = "START" + "m".repeat(50_000) + "END";
    await summarize({
      settings,
      old: [{ role: "user", content: "short one" }, { role: "assistant", content: long }],
      maxTokens: 200,
      context: 4096,
      signal: new AbortController().signal,
    });
    const body: string = streamChat.mock.calls[0][1][1].content;
    expect(body).toContain("Person: short one");
    expect(body).toContain("[…]");
    expect(body).toMatch(/Assistant: STARTm+\n\[…\]\nm+END/);
    // (4096 − 200 − 256) tokens of room, at four characters each, less the fixed text.
    expect(body.length).toBeLessThan((4096 - 200 - 256) * 4 + 100);
  });
});

describe("promptTokens with widgets on screen", () => {
  const settings = { systemPrompt: "", memory: "", interactive: "tools", provider: "lmstudio" } as const;
  afterEach(() => vi.unstubAllGlobals());
  it("counts the extra prompt and list Tools mode sends for them", () => {
    const without = promptTokens(settings);
    vi.stubGlobal("document", { querySelector: () => ({}) });
    expect(promptTokens(settings)).toBeGreaterThan(without + 200);
    // Inline JSON can't change widgets in place, so it sends nothing more.
    const json = promptTokens({ ...settings, interactive: "json" });
    vi.unstubAllGlobals();
    expect(promptTokens({ ...settings, interactive: "json" })).toBe(json);
  });
});
