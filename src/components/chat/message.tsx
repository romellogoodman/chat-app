"use client";
import { lazy, memo, Suspense, useState } from "react";
import {
  Check,
  Copy,
  RotateCcw,
  TriangleAlert,
} from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { Message } from "@/lib/types";
import { SentAttachments } from "./attachments";
import { Reasoning } from "./reasoning";

// The markdown renderer (react-markdown, remark-gfm, highlight.js) is the largest part of the page's
// JavaScript and the first screen doesn't need it, so it loads on its own; ChatApp preloads it once
// the page is idle.
const loadMarkdown = () => import("./markdown");
const Markdown = lazy(() => loadMarkdown().then((m) => ({ default: m.Markdown })));
export function preloadMarkdown() {
  void loadMarkdown();
}

function IconAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            onClick={onClick}
            aria-label={label}
            className="flex size-8 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

// Memoized: while a reply streams, only that message's props change, so the rest of the thread
// skips rendering.
export const MessageView = memo(function MessageView({
  message,
  streaming,
  onRetry,
}: {
  message: Message;
  streaming: boolean;
  onRetry?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(message.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  if (message.role === "user") {
    return (
      <div className="group flex flex-col items-end gap-1">
        {message.attachments?.length ? (
          <SentAttachments items={message.attachments} />
        ) : null}
        {message.content && (
          <div className="max-w-[80%] whitespace-pre-wrap break-words rounded-2xl bg-muted px-4 py-2.5 leading-relaxed">
            {message.content}
          </div>
        )}
        <div className="opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
          <IconAction label={copied ? "Copied" : "Copy"} onClick={copy}>
            {copied ? (
              <Check className="size-4" />
            ) : (
              <Copy className="size-4" />
            )}
          </IconAction>
        </div>
      </div>
    );
  }

  const waiting = streaming && !message.content && !message.reasoning;
  return (
    <div className="group flex flex-col gap-1" aria-busy={streaming || undefined}>
      {message.reasoning && (
        <Reasoning
          text={message.reasoning}
          thinking={streaming && message.reasoningMs === undefined}
          ms={message.reasoningMs}
        />
      )}
      {waiting && (
        <p role="status" className="text-sm text-muted-foreground">
          Waiting for {message.model || "the loaded model"}…
        </p>
      )}
      {message.content && (
        <Suspense
          fallback={
            <div className="prose-chat whitespace-pre-wrap">
              {message.content}
            </div>
          }
        >
          <Markdown text={message.content} streaming={streaming} />
        </Suspense>
      )}
      {message.error && (
        <div className="mt-1 flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          <span className="break-words">{message.error}</span>
        </div>
      )}
      {!streaming && (
        <div className="-ml-1.5 flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100 group-last:opacity-100">
          {message.content && (
            <IconAction label={copied ? "Copied" : "Copy"} onClick={copy}>
              {copied ? (
                <Check className="size-4" />
              ) : (
                <Copy className="size-4" />
              )}
            </IconAction>
          )}
          {onRetry && (
            <IconAction label="Retry" onClick={onRetry}>
              <RotateCcw className="size-4" />
            </IconAction>
          )}
          {message.model && (
            <span className="ml-1 text-xs text-muted-foreground">
              {message.model}
            </span>
          )}
        </div>
      )}
    </div>
  );
});
