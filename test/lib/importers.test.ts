import { describe, expect, it } from "vitest";
import { importChatGPT, isChatGPTExport } from "@/lib/importers/chatgpt";
import { importClaude, isClaudeExport } from "@/lib/importers/claude";
import { chatTitle, toMs } from "@/lib/importers/shared";

// A conversation as ChatGPT's conversations.json has it: a tree of nodes, the shown branch ending
// at current_node. Here the first reply was regenerated (node "r1" is the abandoned branch).
const node = (id: string, parent: string | null, message: Record<string, unknown> | null) => ({ id, parent, message, children: [] });
const said = (id: string, role: string, parts: unknown[], extra: Record<string, unknown> = {}) => ({
  id,
  author: { role },
  create_time: 1_700_000_100,
  content: { content_type: "text", parts },
  ...extra,
});

function chatgptConversation() {
  return {
    id: "conv-1",
    conversation_id: "conv-1",
    title: "  Lisbon trip  ",
    create_time: 1_700_000_000.5,
    update_time: 1_700_000_900,
    default_model_slug: "gpt-5",
    current_node: "r2b",
    mapping: {
      root: node("root", null, null),
      sys: node("sys", "root", { ...said("sys", "system", [""]), metadata: { is_visually_hidden_from_conversation: true } }),
      u1: node("u1", "sys", said("u1", "user", ["Plan a weekend in Lisbon"])),
      r1: node("r1", "u1", said("r1", "assistant", ["First try (regenerated away)"])),
      th: node("th", "u1", {
        id: "th",
        author: { role: "assistant" },
        content: { content_type: "thoughts", thoughts: [{ summary: "Planning", content: "Two days, trams." }] },
      }),
      r2: node("r2", "th", said("r2", "assistant", ["Day one: Alfama."], { metadata: { model_slug: "o3" } })),
      call: node("call", "r2", { ...said("call", "assistant", ["search('trams')"]), recipient: "web" }),
      out: node("out", "call", { ...said("out", "tool", ["results…"]) }),
      r2b: node("r2b", "out", said("r2b", "assistant", ["Day two: Belém."], { create_time: 1_700_000_500 })),
    },
  };
}

describe("ChatGPT export", () => {
  it("is recognized by its mapping and current_node", () => {
    expect(isChatGPTExport([chatgptConversation()])).toBe(true);
    expect(isChatGPTExport([{ uuid: "x", chat_messages: [] }])).toBe(false);
    expect(isChatGPTExport([])).toBe(false);
    expect(isChatGPTExport({ mapping: {}, current_node: "a" })).toBe(false);
  });

  it("keeps the branch on screen, merging a reply split around tool use", () => {
    const r = importChatGPT([chatgptConversation()]);
    expect(r.source).toBe("ChatGPT");
    expect(r.damaged).toEqual([]);
    expect(r.chats).toHaveLength(1);
    const c = r.chats[0];
    expect(c.id).toBe("chatgpt-conv-1");
    expect(c.title).toBe("Lisbon trip");
    expect(c.source).toBe("chatgpt");
    expect(c.createdAt).toBe(1_700_000_000_500); // seconds → ms
    expect(c.updatedAt).toBe(1_700_000_900_000);
    expect(c.messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "Plan a weekend in Lisbon"],
      ["assistant", "Day one: Alfama.\n\nDay two: Belém."],
    ]);
    const reply = c.messages[1];
    expect(reply.model).toBe("o3");
    expect(reply.reasoning).toBe("Planning\n\nTwo days, trams.");
    expect(c.messages[0].model).toBeUndefined();
    // The tool call and its output are counted as left out; the regenerated branch isn't seen at all.
    expect(r.skippedParts).toBe(2);
    expect(r.messages).toBe(2);
    expect(JSON.stringify(c)).not.toContain("regenerated away");
  });

  it("counts pictures in a message as left out and keeps its words", () => {
    const conv = {
      id: "p",
      title: "Photo",
      current_node: "u",
      mapping: {
        u: node("u", null, {
          ...said("u", "user", [{ content_type: "image_asset_pointer", asset_pointer: "file-service://x" }, "What is this?"]),
          content: { content_type: "multimodal_text", parts: [{ content_type: "image_asset_pointer" }, "What is this?"] },
        }),
      },
    };
    const r = importChatGPT([conv]);
    expect(r.chats[0].messages[0].content).toBe("What is this?");
    expect(r.skippedParts).toBe(1);
  });

  it("uses the conversation's default model when a reply names none", () => {
    const conv = { ...chatgptConversation(), current_node: "r1" };
    expect(importChatGPT([conv]).chats[0].messages[1].model).toBe("gpt-5");
  });

  it("leaves out empty conversations and names damaged ones", () => {
    const empty = { id: "e", title: "Nothing", current_node: "s", mapping: { s: node("s", null, said("s", "system", ["hidden"])) } };
    const damaged = { title: "", current_node: "x" };
    const r = importChatGPT([empty, damaged as never]);
    expect(r.chats).toEqual([]);
    expect(r.empty).toBe(1);
    expect(r.damaged).toEqual([{ title: "Untitled 2", reason: "no id or messages" }]);
  });

  it("survives a cycle in the tree", () => {
    const conv = {
      id: "loop",
      current_node: "a",
      mapping: { a: node("a", "b", said("a", "user", ["A"])), b: node("b", "a", said("b", "assistant", ["B"])) },
    };
    const r = importChatGPT([conv]);
    expect(r.chats[0].messages.map((m) => m.content)).toEqual(["B", "A"]);
  });
});

function claudeConversation() {
  return {
    uuid: "c-1",
    name: "Bread",
    created_at: "2026-01-02T03:04:05.000Z",
    updated_at: "2026-01-02T04:00:00.000Z",
    chat_messages: [
      {
        uuid: "h1",
        parent_message_uuid: "00000000-0000-4000-8000-000000000000",
        sender: "human",
        text: "Why did my loaf sink?",
        content: [{ type: "text", text: "Why did my loaf sink?" }],
        created_at: "2026-01-02T03:05:00.000Z",
        attachments: [
          { file_name: "recipe.txt", file_size: 12, file_type: "text/plain", extracted_content: "500g flour" },
          { file_name: "scan.pdf", file_size: 9000, file_type: "application/pdf", extracted_content: "" },
        ],
        files: [{ file_name: "photo.jpg" }],
      },
      {
        uuid: "a-old",
        parent_message_uuid: "h1",
        sender: "assistant",
        text: "An answer that was edited away",
        content: [{ type: "text", text: "An answer that was edited away" }],
      },
      {
        uuid: "a1",
        parent_message_uuid: "h1",
        sender: "assistant",
        text: "flat copy",
        content: [
          { type: "thinking", thinking: "Overproofed?" },
          { type: "text", text: "Probably overproofed." },
          { type: "tool_use" },
          { type: "text", text: "Try a shorter rise." },
        ],
        created_at: "2026-01-02T03:06:00.000Z",
      },
    ],
  };
}

describe("Claude export", () => {
  it("is recognized by its chat_messages and uuid", () => {
    expect(isClaudeExport([claudeConversation()])).toBe(true);
    expect(isClaudeExport([{ chat_messages: [] }])).toBe(false);
    expect(isClaudeExport("[]")).toBe(false);
  });

  it("keeps the branch that ends in the last message, with thinking and extracted files", () => {
    const r = importClaude([claudeConversation()]);
    expect(r.source).toBe("Claude");
    const c = r.chats[0];
    expect(c).toMatchObject({ id: "claude-c-1", title: "Bread", source: "claude" });
    expect(c.createdAt).toBe(Date.parse("2026-01-02T03:04:05.000Z"));
    expect(c.updatedAt).toBe(Date.parse("2026-01-02T04:00:00.000Z"));
    expect(c.messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "Why did my loaf sink?"],
      ["assistant", "Probably overproofed.\n\nTry a shorter rise."],
    ]);
    expect(c.messages[1].reasoning).toBe("Overproofed?");
    expect(c.messages[0].attachments).toEqual([
      { id: "h1-a0", name: "recipe.txt", kind: "text", mime: "text/plain", size: 12, text: "500g flour" },
    ]);
    // tool_use block, the picture in `files`, and the PDF with no extracted text.
    expect(r.skippedParts).toBe(3);
    expect(r.messages).toBe(2);
  });

  it("reads older exports that have only `text`", () => {
    const r = importClaude([
      {
        uuid: "old",
        name: "",
        chat_messages: [
          { sender: "human", text: "  hi  ", created_at: "2025-01-01T00:00:00Z" },
          { sender: "assistant", text: "hello" },
          { sender: "system", text: "ignored" },
        ],
      },
    ]);
    const c = r.chats[0];
    expect(c.title).toBe("Untitled 1");
    expect(c.messages.map((m) => m.content)).toEqual(["hi", "hello"]);
    // With no conversation date, it starts at its first message.
    expect(c.createdAt).toBe(Date.parse("2025-01-01T00:00:00Z"));
  });

  it("cuts a very long extracted file and marks it", () => {
    const long = "x".repeat(200_001);
    const r = importClaude([
      { uuid: "big", chat_messages: [{ uuid: "m", sender: "human", text: "", attachments: [{ extracted_content: long }] }] },
    ]);
    const a = r.chats[0].messages[0].attachments![0];
    expect(a.text).toHaveLength(200_000);
    expect(a.truncated).toBe(true);
    expect(a.name).toBe("attachment-1.txt");
    expect(a.size).toBe(200_001);
  });

  it("leaves out empty conversations and names damaged ones", () => {
    const r = importClaude([{ uuid: "e", name: "Blank", chat_messages: [{ sender: "human", text: "   " }] }, { name: "No id" } as never]);
    expect(r.chats).toEqual([]);
    expect(r.empty).toBe(1);
    expect(r.damaged).toEqual([{ title: "No id", reason: "no id or messages" }]);
  });
});

describe("shared", () => {
  it("toMs reads seconds, milliseconds and ISO strings", () => {
    expect(toMs(1_700_000_000)).toBe(1_700_000_000_000);
    expect(toMs(1_700_000_000_123)).toBe(1_700_000_000_123);
    expect(toMs("2026-01-01T00:00:00Z")).toBe(Date.parse("2026-01-01T00:00:00Z"));
    for (const bad of [0, -5, NaN, Infinity, "", "not a date", null, undefined, {}]) expect(toMs(bad)).toBeUndefined();
  });

  it("chatTitle trims, and numbers untitled chats from 1", () => {
    expect(chatTitle("  Hi ", 0)).toBe("Hi");
    expect(chatTitle("   ", 4)).toBe("Untitled 5");
    expect(chatTitle(7, 0)).toBe("Untitled 1");
  });
});
