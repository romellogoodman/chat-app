// Selected text from a reply as a Markdown quote. The selection arrives as a small tree (the page
// makes it from the DOM), so that code keeps its fence, lists their marks and paragraphs their
// breaks, and buttons and labels drawn around the text are left out.

export type QuoteNode = string | { tag: string; lang?: string; children: QuoteNode[] };

/** The text of code, exactly. */
function raw(node: QuoteNode): string {
  return typeof node === "string" ? node : node.children.map(raw).join("");
}

/** A longer fence than anything inside, so text that itself holds ``` stays whole. */
export function fenceFor(text: string) {
  return "`".repeat(Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length)) + 1);
}

export function fenced(code: string, lang = "") {
  const body = code.replace(/^\n+|\s+$/g, "");
  const fence = fenceFor(body);
  return `${fence}${lang}\n${body}\n${fence}`;
}

const BLOCKS = new Set(["p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "table", "blockquote", "hr", "section"]);

function walk(node: QuoteNode, number = 0): string {
  if (typeof node === "string") return node.replace(/\s*\n\s*/g, " ");
  const { tag, children } = node;
  if (tag === "pre-wrap") return `\n\n${raw(node)}\n\n`;
  if (tag === "pre") return `\n\n${fenced(raw(node), node.lang)}\n\n`;
  if (tag === "code") return raw(node) ? `\`${raw(node)}\`` : "";
  if (tag === "br") return "\n";
  if (tag === "ul" || tag === "ol") {
    let n = 0;
    const items = children.map((c) => (typeof c !== "string" && c.tag === "li" ? walk(c, tag === "ol" ? ++n : 0) : ""));
    return `\n\n${items.filter(Boolean).join("\n")}\n\n`;
  }
  if (tag === "tr") {
    const cells = children.filter((c) => typeof c !== "string").map((c) => walk(c).trim());
    return `\n${cells.join(" | ")}`;
  }
  const inner = children.map((c) => walk(c)).join("");
  if (tag === "li") {
    const mark = number ? `${number}. ` : "- ";
    return mark + tidy(inner).replace(/\n/g, `\n${" ".repeat(mark.length)}`);
  }
  if (tag === "blockquote") return `\n\n${quoted(tidy(inner))}\n\n`;
  return BLOCKS.has(tag) ? `\n\n${inner}\n\n` : inner;
}

/** One blank line between blocks, none at either end; code keeps its own blank lines. */
function tidy(text: string) {
  return text
    .split(/(^`{3,}[^\n]*\n[\s\S]*?\n`{3,}$)/m)
    .map((part, i) => (i % 2 ? part : part.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n")))
    .join("")
    .replace(/^\s+|\s+$/g, "");
}

export function toMarkdown(nodes: QuoteNode[]) {
  return tidy(nodes.map((n) => walk(n)).join(""));
}

function quoted(text: string) {
  return text
    .split("\n")
    .map((line) => (line ? `> ${line}` : ">"))
    .join("\n");
}

/** One quote per message the selection touched, a blank line between them. */
export function asQuote(pieces: string[]) {
  return pieces.filter(Boolean).map(quoted).join("\n\n");
}
