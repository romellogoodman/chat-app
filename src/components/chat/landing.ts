// Finding and marking the words a search matched inside a drawn message. Marks are CSS highlights
// (thread.css), so nothing React drew is touched.
import { matchRanges } from "@/lib/jump";
import { codeFences, LONG_BLOCK_LINES } from "@/lib/markdown-blocks";

const MARK = "chat-match";
const MARK_MS = 3000;
/** Around a reply's own text: its footer, buttons and screen-reader words. */
const NOT_TEXT = "[data-footer], button, .sr-only";
/** A long block's stand-in (BlockChip in text-panel.tsx). */
const CHIP = "button.not-prose[aria-pressed]";
const BLOCK = "p, li, pre, td, th, h1, h2, h3, h4, h5, h6, div";

export function messageElement(root: Element, id: string) {
  return root.querySelector<HTMLElement>(`[data-message="${CSS.escape(id)}"]`);
}

/** The words as they stand in the message's drawn text, even split across highlighted spans.
 *  `source` is its Markdown, for words that are only inside a long block. */
export function findMatches(message: Element, terms: string[], source = "") {
  const nodes: { node: Text; at: number }[] = [];
  let text = "";
  const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (node.parentElement?.closest(NOT_TEXT)) continue;
    // Paragraphs and lines have no text between them; without a break their words would join.
    const block = node.parentElement?.closest(BLOCK);
    if (nodes.length && block !== nodes.at(-1)!.node.parentElement?.closest(BLOCK)) text += "\n";
    nodes.push({ node, at: text.length });
    text += node.data;
  }
  const point = (offset: number) => {
    const found = nodes.findLast((n) => n.at <= offset)!;
    return [found.node, Math.min(offset - found.at, found.node.length)] as const;
  };
  const ranges = matchRanges(text, terms).map(([from, to]) => {
    const range = document.createRange();
    range.setStart(...point(from));
    range.setEnd(...point(to));
    return range;
  });
  // Words only in a long block show nowhere in the thread: point at its chip.
  let chip: HTMLElement | null = null;
  if (!ranges.length) {
    const long = codeFences(source).filter((f) => (f.body + "\n").split("\n").length > LONG_BLOCK_LINES);
    const at = long.findIndex((f) => matchRanges(f.body, terms).length > 0);
    chip = at < 0 ? null : (message.querySelectorAll<HTMLElement>(CHIP)[at] ?? null);
  }
  return { ranges, chip, first: ranges[0] ?? chip };
}

/** The scroll position that puts a match a third of the way down. */
export function landingTop(scroller: Element, target: Range | Element) {
  let box = target.getBoundingClientRect();
  // Text in a block that hasn't been drawn yet has no box: go to the block, then look again.
  if (!box.height && target instanceof Range) box = target.startContainer.parentElement!.closest("[data-code], p, li, div")!.getBoundingClientRect();
  return scroller.scrollTop + box.top - scroller.getBoundingClientRect().top - scroller.clientHeight / 3;
}

let timer: ReturnType<typeof setTimeout> | undefined;
let marked: Element | null = null;

function unmark() {
  clearTimeout(timer);
  marked?.removeAttribute("data-landed");
  marked = null;
  CSS.highlights?.delete(MARK);
}

/** Marks the words, or the message (or chip) when there are none to mark, for a few seconds. */
export function markMatches(message: HTMLElement, match: ReturnType<typeof findMatches> | null) {
  unmark();
  if (match?.ranges.length && CSS.highlights) CSS.highlights.set(MARK, new Highlight(...match.ranges));
  else {
    marked = match?.chip ?? message.querySelector("[data-bubble]") ?? message;
    marked.setAttribute("data-landed", "");
  }
  timer = setTimeout(unmark, MARK_MS);
}
