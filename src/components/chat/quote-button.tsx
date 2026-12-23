"use client";
// Select text in a reply and a small Quote button adds it to the message box as a Markdown quote.
// It only watches the selection: copying is left alone.
import { memo, useCallback, useEffect, useState } from "react";
import { Quote } from "lucide-react";
import { insertIntoDraft, shownDraftKey } from "@/lib/drafts";
import { asQuote, toMarkdown, type QuoteNode } from "@/lib/quote";

/** Drawn around a message's words, not part of them. */
const SKIP = "[data-footer], [data-code] > div:first-child, button, form, .sr-only, [role=status], [role=alert], [aria-hidden=true]";
/** Where the spaces between tags are only formatting. */
const CONTAINERS = /^(div|ul|ol|li|table|thead|tbody|tr|blockquote)$/;

/** The part of `node` that's selected. */
function selected(node: Node, range: Range): QuoteNode | null {
  if (!range.intersectsNode(node)) return null;
  if (node instanceof Text) {
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : node.length;
    const text = node.data.slice(from, to);
    const parent = node.parentElement!.localName;
    return !text || (!text.trim() && text.includes("\n") && CONTAINERS.test(parent)) ? null : text;
  }
  if (!(node instanceof Element) || node.matches(SKIP)) return null;
  const children = [...node.childNodes].map((c) => selected(c, range)).filter((c) => c !== null);
  if (!children.length && node.localName !== "br") return null;
  // Your own messages keep their line breaks.
  if (node.hasAttribute("data-bubble")) return { tag: "pre-wrap", children };
  const lang = node.localName === "pre" ? /language-([\w-]+)/.exec(node.querySelector("code")?.className ?? "")?.[1] : undefined;
  return { tag: node.localName, lang, children };
}

/** The selection as a quote, when it's text in the thread that takes in some of a reply. */
function readSelection(scroller: HTMLElement) {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || !selection.rangeCount) return null;
  const inThread = (node: Node | null) => {
    const element = node instanceof Element ? node : node?.parentElement;
    return Boolean(element && scroller.contains(element) && !element.closest("form, textarea, input, [contenteditable=true]"));
  };
  if (!inThread(selection.anchorNode) || !inThread(selection.focusNode)) return null;
  const range = selection.getRangeAt(0);
  const messages = [...scroller.querySelectorAll("[data-message]")].filter((m) => range.intersectsNode(m));
  let fromReply = false;
  const pieces = messages.map((message) => {
    const tree = selected(message, range);
    const text = tree === null ? "" : toMarkdown([tree]).trim();
    if (text && message.getAttribute("data-role") === "assistant") fromReply = true;
    return text;
  });
  return fromReply ? { quote: asQuote(pieces), range } : null;
}

export const QuoteButton = memo(function QuoteButton({ scroller }: { scroller: React.RefObject<HTMLDivElement | null> }) {
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);

  /** Under the end of the selection, inside the thread's box. */
  const place = useCallback(() => {
    const el = scroller.current;
    const found = el && readSelection(el);
    const box = found && [...found.range.getClientRects()].findLast((r) => r.width > 0);
    if (!el || !box) return setAt(null);
    const view = el.getBoundingClientRect();
    // Scrolled out of sight: nothing to point at.
    if (box.bottom < view.top || box.top > view.bottom) return setAt(null);
    const below = box.bottom + 6 - view.top;
    const top = Math.round(below + 34 > view.height ? Math.max(4, box.top - view.top - 36) : below);
    const left = Math.round(Math.min(Math.max(8, box.right - view.left - 36), view.width - 96));
    setAt((was) => (was && was.top === top && was.left === left ? was : { top, left }));
  }, [scroller]);

  useEffect(() => {
    const el = scroller.current!;
    let frame = 0;
    let dragging = false;
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    // Not while the selection is still being dragged out.
    const onChange = () => !dragging && later();
    const onDown = () => {
      dragging = true;
      setAt(null);
    };
    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      later();
    };
    const onScroll = () => {
      if (!window.getSelection()?.isCollapsed) onChange();
    };
    document.addEventListener("selectionchange", onChange);
    el.addEventListener("pointerdown", onDown);
    window.addEventListener("pointerup", onUp);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("selectionchange", onChange);
      el.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      el.removeEventListener("scroll", onScroll);
    };
  }, [scroller, place]);

  if (!at) return null;
  const quote = () => {
    const found = scroller.current && readSelection(scroller.current);
    const key = shownDraftKey();
    if (!found || key === null) return;
    // A blank line after, or what's typed next would join the quote.
    insertIntoDraft(key, `${found.quote}\n\n`);
    window.getSelection()?.removeAllRanges();
    setAt(null);
    requestAnimationFrame(() => {
      const box = document.querySelector<HTMLTextAreaElement>("main textarea[name=message]");
      box?.focus();
      box?.setSelectionRange(box.value.length, box.value.length);
      if (box) box.scrollTop = box.scrollHeight;
    });
  };
  return (
    <button
      type="button"
      // Keeps the selection while it's pressed.
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
      onClick={quote}
      style={at}
      className="absolute z-20 flex h-8 items-center gap-1.5 rounded-full bg-popover px-3 text-sm shadow-[0_0_0_1px_var(--raise-line),0_4px_14px_var(--lift)] outline-none select-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <Quote className="size-3.5" />
      Quote
    </button>
  );
});
