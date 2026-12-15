"use client";
import { lazy, memo, Suspense, useState } from "react";
import {
  Check,
  Copy,
  RotateCcw,
  TriangleAlert,
  X,
} from "lucide-react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type { Message } from "@/lib/types";
import { copyText } from "@/lib/utils";
import { isToolPart } from "@/lib/gen-ui/parts";
import { WidgetHostContext } from "@/components/gen-ui/context";
import { ToolPartView } from "@/components/gen-ui/tool-part";
import { SentAttachments } from "./attachments";
import { Reasoning } from "./reasoning";
import { AgentSteps, duration } from "./agent-reply";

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
            className="flex size-[30px] items-center justify-center rounded-lg text-faint outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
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
  // "Copied" only once the clipboard has taken it; a refusal says so on the same button.
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const copy = () => {
    const done = (state: "yes" | "no") => {
      setCopied(state);
      setTimeout(() => setCopied(null), state === "yes" ? 1200 : 2500);
    };
    copyText(message.content).then((ok) => done(ok ? "yes" : "no"));
  };
  const copyLabel = copied === "yes" ? "Copied" : copied === "no" ? "Couldn't copy" : "Copy";
  const copyIcon =
    copied === "yes" ? <Check className="size-4" /> : copied === "no" ? <X className="size-4" /> : <Copy className="size-4" />;

  if (message.role === "user") {
    return (
      <div className="group flex flex-col items-end gap-1">
        {message.attachments?.length ? (
          <SentAttachments items={message.attachments} />
        ) : null}
        {message.content && (
          <div className="max-w-[78%] whitespace-pre-wrap break-words rounded-[20px] bg-muted px-4 py-2.5 text-base leading-normal">
            {message.content}
          </div>
        )}
        <div className="-mr-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
          <IconAction label={copyLabel} onClick={copy}>
            {copyIcon}
          </IconAction>
        </div>
      </div>
    );
  }

  const waiting = streaming && !message.content && !message.reasoning && !message.steps;
  // A plain reply that ended with nothing to read: stopped before the first word, or the model
  // sent nothing. (A failed one has its error box; an agent's run says its own.)
  const empty =
    !streaming && !message.content.trim() && !message.error && !message.steps && !message.parts?.some(isToolPart);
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
        <p role="status" className="text-sm text-faint">
          Waiting for {message.model || "the loaded model"}…
        </p>
      )}
      {message.steps ? (
        // An agent's run: its steps and tool cards in order.
        <WidgetHostContext value={{ messageId: message.id, state: message.widgetState, streaming }}>
          <AgentSteps
            message={message}
            streaming={streaming}
            renderText={(text, last, key) => (
              <Suspense key={key} fallback={<div className="prose-chat whitespace-pre-wrap">{text}</div>}>
                <Markdown text={text} streaming={last} />
              </Suspense>
            )}
          />
        </WidgetHostContext>
      ) : message.parts ? (
        // A reply that showed widgets: its text and widgets in the order they came.
        <WidgetHostContext
          value={{ messageId: message.id, state: message.widgetState, streaming }}
        >
          {message.parts.map((part, i) =>
            part.type === "text" ? (
              part.text && (
                <Suspense
                  key={i}
                  fallback={<div className="prose-chat whitespace-pre-wrap">{part.text}</div>}
                >
                  <Markdown text={part.text} streaming={streaming && i === message.parts!.length - 1} />
                </Suspense>
              )
            ) : isToolPart(part) ? (
              <ToolPartView key={part.toolCallId} part={part} />
            ) : null,
          )}
        </WidgetHostContext>
      ) : (
        message.content && (
          <WidgetHostContext
            value={{ messageId: message.id, state: message.widgetState, streaming }}
          >
            <Suspense
              fallback={
                <div className="prose-chat whitespace-pre-wrap">
                  {message.content}
                </div>
              }
            >
              <Markdown text={message.content} streaming={streaming} />
            </Suspense>
          </WidgetHostContext>
        )
      )}
      {empty && <p className="text-sm text-faint">No reply: it was stopped, or the model sent nothing back.</p>}
      {message.error && (
        <div role="alert" className="mt-1 flex items-start gap-2 rounded-xl bg-destructive/8 px-3.5 py-2.5 text-sm text-destructive">
          <TriangleAlert className="mt-0.5 size-4 shrink-0" />
          {/* pre-wrap: a tool's raw text comes on its own "Details:" line. */}
          <span className="min-w-0 break-words whitespace-pre-wrap">{message.error}</span>
        </div>
      )}
      {!streaming && (
        <div className="mt-1 -ml-1.5 flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100 group-last:opacity-100">
          {message.content && (
            <IconAction label={copyLabel} onClick={copy}>
              {copyIcon}
            </IconAction>
          )}
          {onRetry && (
            <IconAction label="Retry" onClick={onRetry}>
              <RotateCcw className="size-4" />
            </IconAction>
          )}
          {message.model && (
            <span className="ml-2 text-xs text-faint">
              {message.run
                ? [
                    "pi",
                    message.model,
                    message.run.tools !== undefined && `${message.run.tools} tool ${message.run.tools === 1 ? "call" : "calls"}`,
                    message.run.ms !== undefined && duration(message.run.ms),
                    message.run.aborted && "stopped",
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : message.model}
            </span>
          )}
        </div>
      )}
    </div>
  );
});
