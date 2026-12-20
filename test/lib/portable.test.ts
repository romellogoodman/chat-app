import { describe, expect, it } from "vitest";
import { chatToMarkdown, FORMAT, parseImport, parseImportData, toChatsFile, VERSION } from "@/lib/portable";
import type { Chat } from "@/lib/types";
import { chat, msg, pngDataUrl, picture, project } from "../helpers";

const file = (chats: unknown[], extra: Record<string, unknown> = {}) =>
  JSON.stringify({ format: FORMAT, version: VERSION, exportedAt: "2026-01-01T00:00:00.000Z", chats, ...extra });

describe("toChatsFile → parseImport", () => {
  it("round-trips chats with every kind of message field", () => {
    const original: Chat[] = [
      chat({
        title: "Trip planning",
        pinnedAt: 5,
        unread: true,
        projectId: "p1",
        summary: { text: "They want Lisbon.", upTo: "m-a", at: 9 },
        messages: [
          msg({ role: "system", content: "Be brief." }),
          msg({ id: "m-a", role: "user", content: "Where to?", attachments: [picture(pngDataUrl())] }),
          msg({
            role: "assistant",
            content: "Lisbon.",
            model: "qwen3",
            reasoning: "Think",
            reasoningMs: 1200,
            parts: [{ type: "text", text: "Lisbon." }],
            widgetState: { "ui:abc": 1 },
          }),
        ],
      }),
      chat({ title: "Empty" }),
    ];
    const text = toChatsFile(original, new Date("2026-03-04T05:06:07Z"));
    const json = JSON.parse(text);
    expect(json.format).toBe("chat-app.chats");
    expect(json.version).toBe(1);
    expect(json.exportedAt).toBe("2026-03-04T05:06:07.000Z");
    expect("projects" in json).toBe(false);

    const parsed = parseImport(text);
    expect(parsed.source).toBe("Chat");
    expect(parsed.damaged).toEqual([]);
    expect(parsed.chats).toEqual(original);
    expect(parsed.messages).toBe(3);
    expect(parsed.projects).toEqual([]);
  });

  it("carries projects when there are some, with their files' text", () => {
    const p = { ...project({ name: "Book", instructions: "Plain words." }), files: [{ id: "f1", name: "a.md", size: 3, pinned: true, addedAt: 1, text: "hey" }] };
    const parsed = parseImport(toChatsFile([], new Date(), [p]));
    expect(parsed.projects).toEqual([p]);
  });

  it("settles agent chats and drops what the sender allowed", () => {
    const c = chat({
      agent: { mode: "edits", allowed: ["bash"], network: true, sessionFile: "/Users/someone/session.jsonl" },
      messages: [
        msg({ role: "user", content: "fix it" }),
        msg({
          role: "assistant",
          content: "",
          run: { startedAt: 1 },
          steps: [
            { type: "text", text: "Looking." },
            { type: "tool", id: "t1", name: "bash", status: "running" },
            { type: "tool", id: "t2", name: "edit", status: "pending", approval: { requestId: "r" } },
            { type: "tool", id: "t3", name: "read", status: "done" },
          ],
        }),
      ],
    });
    const [back] = parseImport(toChatsFile([c])).chats;
    expect(back.agent).toEqual({ mode: "edits" });
    const reply = back.messages[1];
    expect(reply.run?.interrupted).toBe(true);
    expect(reply.content).toBe("Looking.");
    const tools = reply.steps!.filter((s) => s.type === "tool");
    expect(tools.map((s) => s.status)).toEqual(["interrupted", "interrupted", "done"]);
    expect(tools[1]).not.toHaveProperty("approval", { requestId: "r" });
  });
});

describe("parseImport rejects what isn't a chats file", () => {
  it("says so for text that isn't JSON", () => {
    expect(() => parseImport("{not json")).toThrow(/isn't a chats export, or it is damaged or cut short/);
  });

  it("says so for JSON from somewhere else", () => {
    expect(() => parseImport(JSON.stringify({ hello: "world" }))).toThrow(/isn't a chats export from Chat/);
    expect(() => parseImport("[]")).toThrow(/isn't a chats export from Chat/);
    expect(() => parseImport("null")).toThrow(/isn't a chats export from Chat/);
  });

  it("names what is wrong with a damaged envelope, in words", () => {
    expect(() => parseImport(JSON.stringify({ format: FORMAT, version: 1 }))).toThrow(
      "This chats export is damaged: the file has no list of chats.",
    );
    expect(() => parseImport(JSON.stringify({ format: FORMAT, version: 1, chats: "x" }))).toThrow(
      "This chats export is damaged: the file has a list of chats Chat can't read.",
    );
    expect(() => parseImport(JSON.stringify({ format: FORMAT, version: 0, chats: [] }))).toThrow(
      "This chats export is damaged: the file has a version number Chat can't read.",
    );
  });

  it("refuses a file from a newer version", () => {
    expect(() => parseImport(JSON.stringify({ format: FORMAT, version: VERSION + 1, chats: [] }))).toThrow(
      /newer version of Chat/,
    );
  });
});

describe("damaged chats are left out with a reason; the rest import", () => {
  const good = chat({ title: "Good", messages: [msg({ role: "user", content: "hi" })] });

  it.each([
    ["a message with an unknown sender", { title: "Bad role", messages: [{ ...msg({ role: "user" }), role: "robot" }] }, "message 1 has a sender Chat can't read"],
    ["a message with no date", { title: "No date", messages: [{ id: "x", role: "user", content: "" }] }, "message 1 has no date"],
    ["a chat with no title", { messages: [] }, "it has no title"],
    ["a chat that isn't an object", 42, "it isn't a chat"],
    ["an empty id", { id: "", title: "Blank id", messages: [] }, "it has an id Chat can't read"],
  ])("%s", (_, raw, reason) => {
    const base = typeof raw === "object" ? { ...chat(), ...raw } : raw;
    if (typeof raw === "object" && !("title" in raw)) delete (base as Record<string, unknown>).title;
    const parsed = parseImport(file([good, base]));
    expect(parsed.chats.map((c) => c.title)).toEqual(["Good"]);
    expect(parsed.damaged).toHaveLength(1);
    expect(parsed.damaged[0].reason).toBe(reason);
  });

  it("titles a damaged chat by its own title, else its place in the file", () => {
    const parsed = parseImport(file([good, { title: "Named", messages: "nope" }, { messages: [] }]));
    expect(parsed.damaged.map((d) => d.title)).toEqual(["Named", "Chat 3"]);
  });

  it("refuses pictures that aren't data URLs (a picture is never a link out)", () => {
    const bad = chat({
      title: "Tracker",
      messages: [msg({ role: "user", attachments: [{ ...picture("https://example.com/pixel.png") }] })],
    });
    const parsed = parseImport(file([bad]));
    expect(parsed.chats).toEqual([]);
    expect(parsed.damaged[0]).toEqual({ title: "Tracker", reason: "message 1 has attachments Chat can't read" });
  });

  it("names a damaged project", () => {
    const parsed = parseImport(file([], { projects: [{ id: "p", name: "Novel", instructions: 3 }] }));
    expect(parsed.damaged).toEqual([{ title: "Project Novel", reason: "it has instructions Chat can't read" }]);
  });

  it("keeps message parts it doesn't know whole (the AI SDK grows new ones)", () => {
    const part = { type: "tool-show_chart", toolCallId: "t", state: "output-available", input: { kind: "bar" }, extra: [1] };
    const c = { ...chat(), messages: [{ ...msg({ role: "assistant" }), parts: [part] }] };
    expect(parseImport(file([c])).chats[0].messages[0].parts).toEqual([part]);
  });
});

describe("parseImportData picks the reader", () => {
  it("reads a ChatGPT export", () => {
    const data = [
      {
        id: "g1",
        title: "Hi",
        current_node: "b",
        mapping: {
          a: { id: "a", parent: null, message: { id: "a", author: { role: "user" }, content: { content_type: "text", parts: ["Hello"] } } },
          b: { id: "b", parent: "a", message: { id: "b", author: { role: "assistant" }, content: { content_type: "text", parts: ["Hi!"] } } },
        },
      },
    ];
    const r = parseImportData(data);
    expect(r.source).toBe("ChatGPT");
    expect(r.chats[0].id).toBe("chatgpt-g1");
    expect(r.projects).toEqual([]);
  });

  it("reads a Claude export", () => {
    const r = parseImportData([{ uuid: "u1", name: "Hey", chat_messages: [{ sender: "human", text: "Hello" }] }]);
    expect(r.source).toBe("Claude");
    expect(r.chats[0].id).toBe("claude-u1");
  });

  it("reads its own file", () => {
    expect(parseImportData(JSON.parse(file([chat()]))).source).toBe("Chat");
  });
});

describe("chatToMarkdown", () => {
  it("writes a chat to read outside the app", () => {
    const md = chatToMarkdown(
      chat({
        title: "Regex help",
        messages: [
          msg({ role: "system", content: "Secret system prompt" }),
          msg({
            role: "user",
            content: "Match ISO dates",
            attachments: [picture(pngDataUrl(), "shot.png"), { id: "t", name: "notes.txt", kind: "text", mime: "text/plain", size: 3, text: "x" }],
          }),
          msg({ role: "assistant", model: "qwen3", content: "  Use \\d{4}  ", reasoning: " hmm ", reasoningMs: 300 }),
          msg({ role: "assistant", content: "", error: "The server said no." }),
        ],
      }),
    );
    expect(md).toBe(
      [
        "# Regex help",
        "## You",
        "Match ISO dates",
        "_Attached: shot.png (picture), notes.txt (file)_",
        "## qwen3",
        "<details><summary>Thought for 1s</summary>\n\nhmm\n\n</details>",
        "Use \\d{4}",
        "## Assistant",
        "> Error: The server said no.",
      ].join("\n\n") + "\n",
    );
    expect(md).not.toContain("Secret system prompt");
  });

  it("writes widgets as the ```ui fences the app reads back, with what the person did", () => {
    const md = chatToMarkdown(
      chat({
        title: "Pick",
        messages: [
          msg({
            role: "assistant",
            content: "Here.",
            parts: [
              { type: "text", text: "Here." },
              {
                type: "tool-show_choices",
                toolCallId: "call1",
                state: "output-available",
                input: { question: "Which?", options: [{ label: "A" }, { label: "B" }] },
                output: "Shown to the person.",
              },
            ],
            widgetState: { call1: ["B"] },
          }),
        ],
      }),
    );
    expect(md).toContain(
      '```ui\n{"type":"choices","question":"Which?","options":[{"label":"A"},{"label":"B"}]}\n```\n(The person picked: "B".)',
    );
  });
});
