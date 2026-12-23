// Branching and editing: new chats from part of another, and the last message rewritten.
import { describe, expect, it } from "vitest";
import { branchChat, branchTitle, editMessage } from "@/lib/branch";
import { afterSummary } from "@/lib/compact";
import { chat, msg, picture, pngDataUrl } from "../helpers";

let n = 0;
const made = () => ({ now: 5000, uid: () => `new${++n}` });
const messages = [
  msg({ id: "u1", role: "user", content: "one", attachments: [picture(pngDataUrl())] }),
  msg({ id: "a1", role: "assistant", content: "1", versions: [{ content: "uno", createdAt: 1 }], version: 1 }),
  msg({ id: "u2", role: "user", content: "two" }),
  msg({ id: "a2", role: "assistant", content: "2" }),
];
const source = chat({ id: "src", title: "Numbers", projectId: "p", pinnedAt: 3, unread: true, messages });

describe("branchChat", () => {
  it("copies up to and including the reply, with fresh ids, in the same project", () => {
    const b = branchChat(source, "a1", made())!;
    expect(b.messages.map((m) => m.content)).toEqual(["one", "1"]);
    expect(new Set([b.id, ...b.messages.map((m) => m.id)]).size).toBe(3);
    expect(b.messages.some((m) => m.id === "u1" || m.id === "a1")).toBe(false);
    expect(b.messages[1].versions).toEqual(messages[1].versions);
    expect(b).toMatchObject({ title: "Numbers (branch)", projectId: "p", updatedAt: 5000 });
    expect(b.pinnedAt).toBeUndefined();
    expect(b.unread).toBeUndefined();
    expect(source.messages).toHaveLength(4);
  });

  it("keeps a summary only when what it covers was copied, under the new id", () => {
    const summarized = { ...source, summary: { text: "s", upTo: "a1", at: 1 } };
    const b = branchChat(summarized, "a2", made())!;
    expect(b.summary).toEqual({ text: "s", upTo: b.messages[1].id, at: 1 });
    expect(afterSummary(b).messages.map((m) => m.content)).toEqual(["two", "2"]);
    expect(branchChat({ ...source, summary: { text: "s", upTo: "u2", at: 1 } }, "a1", made())!.summary).toBeUndefined();
  });

  it("stays incognito, and refuses agent chats", () => {
    expect(branchChat({ ...source, private: true }, "a1", made())!.private).toBe(true);
    expect(branchChat({ ...source, agent: { mode: "ask" } }, "a1", made())).toBeNull();
    expect(branchChat(source, "nope", made())).toBeNull();
  });

  it("numbers titles so they can be told apart", () => {
    expect(branchTitle("A")).toBe("A (branch)");
    expect(branchTitle("A (branch)", ["A (branch)", "A (branch 2)"])).toBe("A (branch 3)");
  });
});

describe("editMessage", () => {
  it("rewrites the last sent message where it is and drops its reply", () => {
    const { chat: c, branched } = editMessage(source, "u2", "deux", made())!;
    expect(branched).toBe(false);
    expect(c.id).toBe("src");
    expect(c.messages.map((m) => m.content)).toEqual(["one", "1", "deux"]);
    expect(c.messages[2].id).toBe("u2");
  });

  it("starts a new chat for an earlier one, keeping its attachments and the original", () => {
    const { chat: c, branched } = editMessage(source, "u1", "eins", made())!;
    expect(branched).toBe(true);
    expect(c.id).not.toBe("src");
    expect(c.messages.map((m) => m.content)).toEqual(["eins"]);
    expect(c.messages[0].attachments).toEqual(messages[0].attachments);
    expect(source.messages[0].content).toBe("one");
  });

  it("drops a summary that covered the edited message", () => {
    const covered = { ...source, summary: { text: "s", upTo: "u2", at: 1 } };
    expect(editMessage(covered, "u2", "x", made())!.chat.summary).toBeUndefined();
    const before = { ...source, summary: { text: "s", upTo: "a1", at: 1 } };
    expect(editMessage(before, "u2", "x", made())!.chat.summary?.upTo).toBe("a1");
  });

  it("only edits the person's messages in plain chats", () => {
    expect(editMessage(source, "a1", "x", made())).toBeNull();
    expect(editMessage({ ...source, agent: { mode: "ask" } }, "u1", "x", made())).toBeNull();
  });
});
