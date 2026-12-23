import { describe, expect, it } from "vitest";
import { asQuote, fenced, toMarkdown, type QuoteNode } from "@/lib/quote";

const el = (tag: string, ...children: QuoteNode[]): QuoteNode => ({ tag, children });

describe("toMarkdown", () => {
  it("keeps paragraphs apart and inline code marked", () => {
    expect(toMarkdown([el("div", el("p", "Use ", el("code", "map"), " here."), el("p", "Then stop."))])).toBe("Use `map` here.\n\nThen stop.");
  });

  it("puts code back in a fence with its language, blank lines kept", () => {
    const pre: QuoteNode = { tag: "pre", lang: "py", children: [el("code", "a = 1\n\n\n\n", el("span", "b"), " = 2\n")] };
    expect(toMarkdown([el("div", el("p", "So:"), pre)])).toBe("So:\n\n```py\na = 1\n\n\n\nb = 2\n```");
  });

  it("marks list items, numbered ones counting", () => {
    expect(toMarkdown([el("ol", el("li", "one"), el("li", "two"))])).toBe("1. one\n2. two");
    expect(toMarkdown([el("ul", el("li", "a", el("ul", el("li", "b"))))])).toBe("- a\n\n  - b");
  });

  it("joins table cells and keeps your own line breaks", () => {
    expect(toMarkdown([el("table", el("tbody", el("tr", el("td", "a"), el("td", "b"))))])).toBe("a | b");
    expect(toMarkdown([el("pre-wrap", "line one\nline two")])).toBe("line one\nline two");
  });
});

describe("asQuote", () => {
  it("quotes every line, one quote per message", () => {
    expect(asQuote(["a\n\nb", "", "c"])).toBe("> a\n>\n> b\n\n> c");
  });

  it("uses a longer fence around code that holds one", () => {
    expect(fenced("```\nx\n```")).toBe("````\n```\nx\n```\n````");
  });
});
