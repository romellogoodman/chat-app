"use client";
import { lazy, Suspense } from "react";

// The same chunk the thread loads for replies, so widgets don't pull it into the first screen.
const Markdown = lazy(() => import("@/components/chat/markdown").then((m) => ({ default: m.Markdown })));

export function LazyMarkdown({ text }: { text: string }) {
  return (
    <Suspense fallback={<div className="whitespace-pre-wrap">{text}</div>}>
      <Markdown text={text} />
    </Suspense>
  );
}
