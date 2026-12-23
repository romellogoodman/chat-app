"use client";
// A model's HTML or SVG, running in a sealed frame (src/lib/html-frame.ts). Loaded only when
// someone first presses Preview; leaving it removes the frame, which stops whatever it was doing.
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  FIRST_HEIGHT,
  previewDocument,
  previewScheme,
  readFrameMessage,
  type PreviewKind,
} from "@/lib/html-frame";
import { cn } from "@/lib/utils";

/** The app's own light or dark: a class on <html>, which follows Settings › Appearance. */
function watchDark(changed: () => void) {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}
const isDark = () => document.documentElement.classList.contains("dark");

export default function HtmlPreview({
  code,
  kind,
  fill,
}: {
  code: string;
  kind: PreviewKind;
  /** Take the height of the space around it (the side panel), not the page's. */
  fill?: boolean;
}) {
  const dark = useSyncExternalStore(watchDark, isDark, () => false);
  const scheme = previewScheme(code, kind, dark);
  const doc = previewDocument(code, kind, scheme);
  // A new page is a new frame: nothing carries over from the one before.
  return <Frame key={doc} doc={doc} scheme={scheme} fill={fill} />;
}

function Frame({ doc, scheme, fill }: { doc: string; scheme: "light" | "dark"; fill?: boolean }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(FIRST_HEIGHT);
  const [blocked, setBlocked] = useState(false);
  useLayoutEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const message = readFrameMessage(event.data);
      if (!message) return;
      if ("blocked" in message) setBlocked(true);
      else setHeight(message.height);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);
  // In a code block, inset by the block's 1px line so the page doesn't paint over it.
  return (
    <div className={cn("font-sans", fill ? "flex h-full flex-col" : "mx-px mb-px overflow-hidden rounded-b-[11px]")}>
      <iframe
        ref={frame}
        title="Preview"
        sandbox="allow-scripts"
        // No camera, microphone, clipboard or full screen.
        allow=""
        referrerPolicy="no-referrer"
        srcDoc={doc}
        style={{ colorScheme: scheme, height: fill ? undefined : height }}
        className={cn("block w-full border-0 bg-[Canvas]", fill && "min-h-0 flex-1")}
      />
      {blocked && (
        <p role="status" className="px-3.5 py-2 text-xs text-faint">
          This page asked for something online. Previews stay offline.
        </p>
      )}
    </div>
  );
}
