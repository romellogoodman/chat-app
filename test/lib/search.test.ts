import { describe, expect, it } from "vitest";
import { indexChats, queryTerms, searchChats } from "@/lib/search";
import { chat, msg } from "../helpers";

const regex = chat({
  title: "Regex for ISO dates",
  updatedAt: 10,
  messages: [msg({ role: "user", content: "How do I match 2026-01-02?" }), msg({ role: "assistant", content: "Use \\d{4}-\\d{2}-\\d{2}." })],
});
const bread = chat({
  title: "Bread",
  updatedAt: 20,
  messages: [msg({ role: "user", content: "My sourdough\n\nsank. Was it the   regex of proofing?" })],
});
const older = chat({ title: "ISO paper sizes", updatedAt: 5, messages: [msg({ role: "user", content: "A4 vs letter" })] });

describe("queryTerms", () => {
  it("splits on anything that isn't a letter or digit, lower-cased, without repeats", () => {
    expect(queryTerms("  Reg, ISO! reg  ")).toEqual(["reg", "iso"]);
    expect(queryTerms("café-crème")).toEqual(["café", "crème"]);
    expect(queryTerms("   ...  ")).toEqual([]);
  });
});

describe("searchChats", () => {
  const entries = indexChats([regex, bread, older]);

  it("needs every word to start a word in the chat", () => {
    expect(searchChats(entries, "reg iso").map((h) => h.chat.title)).toEqual(["Regex for ISO dates"]);
    expect(searchChats(entries, "egex")).toEqual([]); // not at a word start
    expect(searchChats(entries, "")).toEqual([]);
  });

  it("ranks a title match above a match in the messages only, then newer first", () => {
    expect(searchChats(entries, "regex").map((h) => h.chat.title)).toEqual(["Regex for ISO dates", "Bread"]);
    expect(searchChats(entries, "iso").map((h) => h.chat.title)).toEqual(["Regex for ISO dates", "ISO paper sizes"]);
  });

  it("marks where the words are in a snippet of message text", () => {
    const [hit] = searchChats(entries, "sank proofing");
    expect(hit.inTitle).toBe(false);
    const { text, marks } = hit.snippet!;
    expect(text).toContain("sank.");
    expect(text).not.toMatch(/\n|\s{2}/); // whitespace folded
    const marked = marks.map(([a, b]) => text.slice(a, b));
    expect(marked).toEqual(["sank", "proofing"]);
  });

  it("has no snippet when only the title matched", () => {
    const [hit] = searchChats(entries, "paper");
    expect(hit.inTitle).toBe(true);
    expect(hit.snippet).toBeUndefined();
  });

  it("keeps a snippet inside one message", () => {
    const two = indexChats([
      chat({ messages: [msg({ role: "user", content: "alpha beta" }), msg({ role: "assistant", content: "gamma delta" })] }),
    ]);
    expect(searchChats(two, "gamma")[0].snippet!.text).toBe("gamma delta");
    expect(searchChats(two, "beta")[0].snippet!.text).toBe("alpha beta");
  });

  it("treats regex characters in the query as text", () => {
    expect(() => searchChats(entries, "(.*")).not.toThrow();
    expect(searchChats(entries, "d{4}")).toHaveLength(1);
  });

  it("stops at the limit", () => {
    const many = indexChats(Array.from({ length: 80 }, (_, i) => chat({ title: `note ${i}`, updatedAt: i })));
    const hits = searchChats(many, "note");
    expect(hits).toHaveLength(50);
    expect(hits[0].chat.title).toBe("note 79");
    expect(searchChats(many, "note", 3)).toHaveLength(3);
  });
});

describe("where a hit opens", () => {
  it("is the first message holding every word, not the first word", () => {
    const c = chat({
      messages: [msg({ role: "user", content: "about zebras" }), msg({ role: "assistant", content: "zebra stripes" })],
    });
    const [hit] = searchChats(indexChats([c]), "zebra stripes");
    expect(hit.messageId).toBe(c.messages[1].id);
    expect(hit.snippet!.text).toContain("zebra stripes");
  });
});
