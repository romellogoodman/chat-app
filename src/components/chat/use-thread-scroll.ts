"use client";
// The thread's scrolling. An opened chat starts at its newest message and follows what arrives.
// A message just sent goes near the top instead, and its reply fills in below without moving
// anything; pressing Latest, or scrolling down to the end, follows again. Nothing here runs React
// per streamed token: sizes come from a ResizeObserver and only the two flags below are state.
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { followAfterScroll, sentScrollTop, TOP_GAP } from "@/lib/scroll";
import { findMatches, landingTop, markMatches, messageElement } from "./landing";

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
/** The newest text is further below than this: offer a way to it. */
const AWAY = 70;

export function useThreadScroll() {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const s = useRef({
    follow: true,
    last: 0,
    /** The message just sent: room is kept below it so it can sit at the top. */
    sent: null as string | null,
    /** The person has scrolled or clicked since it was sent. */
    touched: false,
    pointer: false,
    /** As of the last measure: the newest text was out of sight. */
    below: false,
    landing: 0,
  });
  const [below, setBelow] = useState(false);
  const [long, setLong] = useState(false);

  /** The content's own height, without the room kept below a sent message. */
  const natural = useCallback(() => {
    const padding = getComputedStyle(contentRef.current!);
    return listRef.current!.offsetHeight + parseFloat(padding.paddingTop) + parseFloat(padding.paddingBottom);
  }, []);
  const measure = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !listRef.current) return;
    const height = natural();
    s.current.below = height - el.scrollTop - el.clientHeight > AWAY;
    setBelow(s.current.below);
    setLong(height > el.clientHeight * 2);
  }, [natural]);

  /** Keeps enough height under the sent message for it to stay at the top while the reply is short. */
  const holdRoom = useCallback(() => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content) return null;
    const node = s.current.sent ? messageElement(content, s.current.sent) : null;
    if (!node) {
      content.style.minHeight = "";
      return null;
    }
    const top = node.getBoundingClientRect().top - content.getBoundingClientRect().top;
    const target = sentScrollTop(top, node.offsetHeight, el.clientHeight);
    content.style.minHeight = `${target + el.clientHeight}px`;
    return target;
  }, []);

  /** A message was just sent (or a reply asked for again). */
  const showSent = useCallback(
    (messageId: string, opening = false) => {
      const el = scrollRef.current;
      if (!el) return;
      cancelAnimationFrame(s.current.landing);
      s.current.sent = messageId;
      s.current.follow = false;
      s.current.touched = false;
      const target = holdRoom();
      if (target === null) return;
      // A short glide shows where things went; from far away it would only be a blur.
      const smooth = !opening && !calm() && Math.abs(target - el.scrollTop) < el.clientHeight;
      el.scrollTo({ top: target, behavior: smooth ? "smooth" : "instant" });
      measure();
    },
    [holdRoom, measure],
  );

  /** A waiting message went by itself: shown like one just sent, unless the person is still reading
   *  further up. (The new message is drawn but not measured yet, so `below` is from before it.) */
  const showNext = useCallback(
    (messageId: string) => {
      if (s.current.follow || !s.current.below) showSent(messageId);
    },
    [showSent],
  );

  const latest = useCallback(
    (how: ScrollBehavior = "smooth") => {
      const el = scrollRef.current;
      const content = contentRef.current;
      if (!el || !content) return;
      cancelAnimationFrame(s.current.landing);
      // With room still held below a short reply, its end is where the view already belongs.
      s.current.follow = natural() >= content.offsetHeight - 1;
      el.scrollTo({ top: el.scrollHeight, behavior: calm() ? "instant" : how });
    },
    [natural],
  );

  /**
   * Lands on a message, or on the first of `terms` inside it, and marks the words. Blocks off
   * screen are drawn only when they come near (content-visibility), so their heights are guesses:
   * it looks again each frame and corrects until the place holds still.
   */
  const land = useCallback((messageId: string, terms: string[] = [], source = "") => {
    const el = scrollRef.current;
    const content = contentRef.current;
    if (!el || !content) return;
    const state = s.current;
    cancelAnimationFrame(state.landing);
    state.follow = false;
    state.touched = true;
    let still = 0;
    let frames = 0;
    const step = () => {
      const node = messageElement(content, messageId);
      if (!node) return;
      const match = terms.length ? findMatches(node, terms, source) : null;
      const goal = match?.first ? landingTop(el, match.first) : el.scrollTop + node.getBoundingClientRect().top - el.getBoundingClientRect().top - TOP_GAP;
      const top = Math.max(0, Math.min(goal, el.scrollHeight - el.clientHeight));
      if (Math.abs(top - el.scrollTop) < 1.5) still++;
      else {
        still = 0;
        el.scrollTo({ top, behavior: "instant" });
      }
      frames++;
      // Markdown and highlighting arrive a moment after the chat opens: keep looking that long.
      if ((still < 8 || frames < 30) && frames < 180) state.landing = requestAnimationFrame(step);
      else markMatches(node, match);
    };
    step();
  }, []);

  // The observer's first call, after the chat's first layout and before it's painted, also puts an
  // opened chat at its end. Scrolling here instead would lay the whole chat out twice.
  useLayoutEffect(() => {
    const el = scrollRef.current!;
    const content = contentRef.current!;
    const state = s.current;
    const selecting = () => {
      const selection = window.getSelection();
      return Boolean(selection && !selection.isCollapsed && el.contains(selection.anchorNode));
    };
    const onResize = () => {
      holdRoom();
      if (state.follow && !(state.pointer && selecting())) el.scrollTop = el.scrollHeight;
      measure();
    };
    const resize = new ResizeObserver(onResize);
    resize.observe(listRef.current!);
    resize.observe(el);

    const onScroll = () => {
      const top = el.scrollTop;
      state.follow = followAfterScroll(state.follow, {
        top,
        last: state.last,
        view: el.clientHeight,
        height: el.scrollHeight,
        padded: natural() < content.offsetHeight - 1,
      });
      state.last = top;
      measure();
    };
    // The person's own hand: stop a landing, and remember they're reading where they want to.
    const onInput = () => {
      state.touched = true;
      cancelAnimationFrame(state.landing);
    };
    const onWheel = (e: WheelEvent) => {
      onInput();
      // Before the scroll event, or new text could pull them back first.
      if (e.deltaY < 0 && el.scrollHeight > el.clientHeight) state.follow = false;
    };
    const onDown = () => {
      state.pointer = true;
      onInput();
    };
    const onUp = () => {
      // Text left selected stays put: it may be about to be copied or quoted.
      if (state.pointer && selecting()) state.follow = false;
      state.pointer = false;
    };
    const onKey = (e: KeyboardEvent) => {
      if (/^(Arrow(Up|Down)|Page(Up|Down)|Home|End| )$/.test(e.key)) onInput();
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    el.addEventListener("wheel", onWheel, { passive: true });
    el.addEventListener("touchstart", onInput, { passive: true });
    el.addEventListener("pointerdown", onDown, { passive: true });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("keydown", onKey);
    return () => {
      resize.disconnect();
      cancelAnimationFrame(state.landing);
      el.removeEventListener("scroll", onScroll);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("touchstart", onInput);
      el.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("keydown", onKey);
    };
  }, [holdRoom, measure, natural]);

  /** Something in the working reply needs the person (an approval): show it, unless they've moved. */
  const reveal = useCallback((messageId: string) => {
    const el = scrollRef.current;
    const node = contentRef.current && messageElement(contentRef.current, messageId);
    if (!el || !node || s.current.touched || s.current.follow) return;
    const hidden = node.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom + TOP_GAP;
    if (hidden > 0) el.scrollBy({ top: hidden, behavior: calm() ? "instant" : "smooth" });
  }, []);

  return { scrollRef, contentRef, listRef, below, long, showSent, showNext, latest, land, reveal };
}
