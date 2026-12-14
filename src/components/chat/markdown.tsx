"use client";
import { memo, useState } from "react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { Check, Copy } from "lucide-react";
import { splitBlocks } from "@/lib/markdown-blocks";

/** Closes an unterminated ``` fence so a code block renders while it streams in. */
function closeFences(text: string) {
  const fences = text.match(/^\s*```/gm)?.length ?? 0;
  return fences % 2 === 1 ? text + "\n```" : text;
}

function CodeBlock({
  children,
  className,
}: {
  children?: React.ReactNode;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const lang = /language-([\w-]+)/.exec(className || "")?.[1];
  const copy = (e: React.MouseEvent<HTMLButtonElement>) => {
    const pre = e.currentTarget.closest("[data-code]")?.querySelector("pre");
    navigator.clipboard.writeText(pre?.innerText ?? "");
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };
  return (
    <div
      data-code
      className="not-prose my-4 overflow-hidden rounded-xl border bg-muted/40"
    >
      <div className="flex items-center justify-between border-b px-3 py-1.5 text-xs text-muted-foreground">
        <span>{lang ?? "text"}</span>
        <button
          onClick={copy}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground"
        >
          {copied ? (
            <Check className="size-3.5" />
          ) : (
            <Copy className="size-3.5" />
          )}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto p-3 text-[13px] leading-relaxed">
        <code className={className}>{children}</code>
      </pre>
    </div>
  );
}

const remarkPlugins = [remarkGfm];
// rehype-highlight builds a new highlight.js instance (and recompiles every grammar) each time the
// plugin is attached, and react-markdown attaches plugins on every render. Build it once and hand
// the same transformer to every render.
const highlight = rehypeHighlight({ detect: true });
const rehypePlugins: Options["rehypePlugins"] = [() => highlight];
const components: Components = {
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children, ...props }) => {
    const block =
      /language-|hljs/.test(className || "") ||
      String(children).includes("\n");
    if (block) return <CodeBlock className={className}>{children}</CodeBlock>;
    return (
      <code
        className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[0.875em]"
        {...props}
      >
        {children}
      </code>
    );
  },
  a: ({ children, href }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="underline underline-offset-2"
    >
      {children}
    </a>
  ),
};

const Block = memo(function Block({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypePlugins}
      components={components}
    >
      {text}
    </ReactMarkdown>
  );
});

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  // Settled blocks keep their text, so memo skips them; only the growing last block re-renders.
  const blocks = splitBlocks(text);
  return (
    <div className="prose-chat">
      {blocks.map((b, i) => (
        <Block key={i} text={i === blocks.length - 1 ? closeFences(b) : b} />
      ))}
    </div>
  );
});
