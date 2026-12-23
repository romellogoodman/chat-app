// Retried replies keep every version; the message reads as the one showing.
import { describe, expect, it } from "vitest";
import { chatToMarkdown, parseImport, toChatsFile } from "@/lib/portable";
import { indexChats, searchChats } from "@/lib/search";
import type { Message } from "@/lib/types";
import { addVersion, hasReply, selectChatVersion, selectVersion, versionCount, versionIndex } from "@/lib/versions";
import { chat, msg, picture, pngDataUrl } from "../helpers";

const first = msg({ id: "r", role: "assistant", content: "first", model: "a", createdAt: 1, widgetState: { w: 1 } });
const two = () => addVersion(first, { content: "second", createdAt: 2, model: "b" });

describe("versions", () => {
  it("adds a new version and shows it, keeping the old one with all it had", () => {
    const m = two();
    expect([m.id, m.role, m.content, m.model]).toEqual(["r", "assistant", "second", "b"]);
    expect([versionIndex(m), versionCount(m)]).toEqual([1, 2]);
    expect(m.widgetState).toBeUndefined();
    expect(m.versions).toEqual([{ content: "first", model: "a", createdAt: 1, widgetState: { w: 1 } }]);
  });

  it("switches between versions without losing or reordering any", () => {
    const three = addVersion(two(), { content: "third", createdAt: 3 });
    const back = selectVersion(three, 0);
    expect([back.content, back.widgetState, versionIndex(back), versionCount(back)]).toEqual(["first", { w: 1 }, 0, 3]);
    expect(selectVersion(back, 1).content).toBe("second");
    expect(selectVersion(back, 2)).toEqual(three);
    expect(selectVersion(back, 9)).toBe(back);
    // Retried while an older one shows: the new one still goes last.
    expect(selectVersion(addVersion(back, { content: "fourth", createdAt: 4 }), 2).content).toBe("third");
  });

  it("doesn't keep a version with nothing written (an error alone)", () => {
    const failed = msg({ id: "r", role: "assistant", content: "", error: "no" });
    expect(hasReply(failed)).toBe(false);
    const next = addVersion(failed, { content: "ok", createdAt: 2 });
    expect(next.versions).toBeUndefined();
    expect(next.error).toBeUndefined();
  });

  it("counts a widget with no words as a reply", () => {
    expect(hasReply({ content: "", parts: [{ type: "tool-show_chart", toolCallId: "t", state: "input-available", input: {} }] as Message["parts"] })).toBe(true);
  });

  it("drops a summary written from the version that was showing", () => {
    const messages = [msg({ id: "u", role: "user", content: "q" }), two(), msg({ id: "v", role: "user", content: "r" }), { ...two(), id: "s" }];
    const c = chat({ messages, summary: { text: "sum", upTo: "v", at: 1 } });
    expect(selectChatVersion(c, "r", 0).summary).toBeUndefined();
    expect(selectChatVersion(c, "s", 0).summary).toEqual(c.summary);
    expect(selectChatVersion(c, "r", 1)).toBe(c);
  });

  it("is the showing version that's searched and exported as Markdown", () => {
    const c = chat({ messages: [selectVersion(two(), 0)] });
    expect(chatToMarkdown(c)).toContain("first");
    expect(chatToMarkdown(c)).not.toContain("second");
    expect(searchChats(indexChats([c]), "second")).toEqual([]);
    expect(searchChats(indexChats([c]), "first")).toHaveLength(1);
  });

  it("survives export and import, pictures and widget state included", () => {
    const other = { content: "old", createdAt: 1, widgetState: { w: [1] }, attachments: [picture(pngDataUrl())] };
    const c = chat({ messages: [msg({ role: "assistant", content: "new", versions: [other], version: 1 })] });
    const [back] = parseImport(toChatsFile([c])).chats;
    expect(back.messages[0].versions).toEqual([other]);
    expect(back.messages[0].version).toBe(1);
  });
});
