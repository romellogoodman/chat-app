// Checks that rendering markdown block by block gives the same HTML as rendering it whole.
//   node bench/check-blocks.mjs
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { splitBlocks } from "../src/lib/markdown-blocks.ts";
import { makeHistory, makeReply } from "./content.mjs";

const md = (text) =>
  renderToStaticMarkup(
    h(ReactMarkdown, { remarkPlugins: [remarkGfm], rehypePlugins: [[rehypeHighlight, { detect: true, ignoreMissing: true }]] }, text),
  );

const cases = [
  "a\n\nb",
  "- one\n- two\n\n- three\n\nAfter",
  "1. one\n\n2. two\n\n   continued\n\n3. three",
  "```js\nconst a = 1;\n\n\nconst b = 2;\n```\n\nafter",
  "~~~\n```\n\nx\n~~~\n\ny",
  "> quote\n\n> another\n\ntext",
  "| a | b |\n| - | - |\n| 1 | 2 |\n\npara",
  "para\n\n    indented code\n\nnext",
  "Title\n===\n\n---\n\n* star\n\n+ plus",
  "See [x].\n\n[x]: https://example.com",
  "Text[^1]\n\n[^1]: note",
  "- item\n\n  more of item\n\n```\ncode\n```",
  ...Array.from({ length: 20 }, (_, i) => makeReply(500 + i, 800, { tables: i % 2 === 0 })),
  ...makeHistory(77, 30).map((m) => m.content),
];

let bad = 0;
for (const [i, text] of cases.entries()) {
  const whole = md(text);
  const parts = splitBlocks(text).map(md).join("");
  // Block boundaries drop the newline React-markdown puts between top-level elements.
  const norm = (s) => s.replace(/>\n</g, "><");
  if (norm(whole) !== norm(parts)) {
    bad++;
    console.log(`case ${i} differs\n--- whole\n${whole.slice(0, 600)}\n--- parts\n${parts.slice(0, 600)}`);
  }
}
console.log(`${cases.length - bad}/${cases.length} cases render the same`);
process.exit(bad ? 1 : 0);
