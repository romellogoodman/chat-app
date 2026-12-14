"use client";
import { lazy, memo, Suspense, useState } from "react";
import {
  Check,
  ChevronRight,
  Copy,
  RotateCcw,
  TriangleAlert,
} from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { Message } from "@/lib/types";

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
            className="flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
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
  const [showThinking, setShowThinking] = useState(false);
  const copy = () => {
    navigator.clipboard.writeText(message.content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  if (message.role === "user") {
    return (
      <div className="group flex flex-col items-end gap-1">
        <div className="max-w-[80%] whitespace-pre-wrap break-words rounded-3xl bg-muted px-4 py-2.5 leading-relaxed">
          {message.content}
        </div>
        <div className="opacity-0 transition-opacity group-hover:opacity-100">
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
    <div className="group flex flex-col gap-1">
      {message.reasoning && (
        <button
          onClick={() => setShowThinking((s) => !s)}
          className="flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        >
          <ChevronRight
            className={cn(
              "size-4 transition-transform",
              showThinking && "rotate-90",
            )}
          />
          {streaming && !message.content ? "Thinking…" : "Reasoning"}
        </button>
      )}
      {message.reasoning && showThinking && (
        <div className="whitespace-pre-wrap border-l-2 pl-3 text-sm leading-relaxed text-muted-foreground">
          {message.reasoning}
        </div>
      )}
      {waiting && (
        <div
          className="my-2 size-3 animate-pulse rounded-full bg-foreground"
          aria-label="Waiting for the model"
        />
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
        <div className="-ml-1.5 flex items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-last:opacity-100">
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
