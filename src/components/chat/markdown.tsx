"use client";
import { lazy, memo, Suspense, use, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { Check, Copy, X } from "lucide-react";
import remend from "remend";
import { LONG_BLOCK_LINES, openFenceLine, splitBlocks } from "@/lib/markdown-blocks";
import { cn, copyText } from "@/lib/utils";
import { UiFence } from "@/components/gen-ui/ui-fence";
import { WidgetHostContext } from "@/components/gen-ui/context";
import { BlockChip, previewKind } from "./text-panel";

// The frame's code is fetched the first time someone presses Preview.
const HtmlPreview = lazy(() => import("./html-preview"));

type HastNode = { type: string; value?: string; children?: HastNode[] };

/** The code's own text, read from the syntax tree, so copying never picks up anything the page
 *  draws around it. */
function textOf(node: HastNode | undefined): string {
  if (!node) return "";
  if (node.type === "text") return node.value ?? "";
  return node.children?.map(textOf).join("") ?? "";
}

function CodeBlock({
  children,
  className,
  code,
  incomplete,
}: {
  children?: React.ReactNode;
  className?: string;
  /** The source text, for copying. */
  code: string;
  /** The fence hasn't closed yet: no highlighting and no copy until it does. */
  incomplete?: boolean;
}) {
  // "Copied" only once the clipboard has taken it; a refusal says so on the same button.
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const lang = /language-([\w-]+)/.exec(className || "")?.[1];
  // In a reply, a long block is a chip that opens beside the chat (text-panel.tsx).
  const inReply = use(WidgetHostContext);
  // Nothing runs while its reply is still being written. The preview is remembered by the code it
  // was asked for, so a block whose text changes under it goes back to code.
  const kind = incomplete || inReply?.streaming ? null : previewKind(lang);
  const [shown, setShown] = useState<string | null>(null);
  const previewing = kind !== null && shown === code;
  const long = Boolean(inReply) && code.split("\n").length > LONG_BLOCK_LINES;
  const copy = () => {
    void copyText(code.replace(/\n$/, "")).then((ok) => {
      setCopied(ok ? "yes" : "no");
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(null), ok ? 1500 : 2500);
    });
  };
  if (long) return <BlockChip code={code} lang={lang} incomplete={incomplete} />;
  return (
    <div
      data-code
      data-incomplete={incomplete || undefined}
      aria-busy={incomplete || undefined}
      // Finished blocks skip layout and paint while they're off screen.
      className={cn(
        "not-prose my-4 overflow-hidden rounded-xl bg-well shadow-[inset_0_0_0_1px_var(--well-line)]",
        !incomplete &&
          !previewing &&
          "[contain-intrinsic-size:auto_200px] [content-visibility:auto]",
      )}
    >
      <div className="flex h-[34px] items-center justify-between pr-1.5 pl-3.5 font-sans text-xs text-faint">
        <span>{lang}</span>
        {!incomplete && (
          <div className="flex items-center gap-0.5">
          {kind && (
            <button
              type="button"
              onClick={() => setShown(previewing ? null : code)}
              className="flex h-6 items-center rounded-md px-2 outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              {previewing ? "Code" : "Preview"}
            </button>
          )}
          <button
            onClick={copy}
            aria-label={copied === "yes" ? "Copied" : copied === "no" ? "Couldn't copy" : "Copy code"}
            title={copied === "no" ? "Couldn't copy" : undefined}
            className="flex size-6 items-center justify-center rounded-md outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {copied === "yes" ? (
              <Check className="size-3.5" />
            ) : copied === "no" ? (
              <X className="size-3.5" />
            ) : (
              <Copy className="size-3.5" />
            )}
            <span className="sr-only" aria-live="polite">
              {copied === "yes" ? "Copied" : copied === "no" ? "Couldn't copy" : ""}
            </span>
          </button>
          </div>
        )}
      </div>
      {previewing ? (
        <Suspense fallback={<p className="px-4 pb-3.5 font-sans text-xs text-faint">Opening…</p>}>
          <HtmlPreview code={code} kind={kind} />
        </Suspense>
      ) : (
        <pre className="overflow-x-auto px-4 pb-3.5 text-[13px] leading-[1.6]">
          <code className={className}>{children}</code>
        </pre>
      )}
    </div>
  );
}

const remarkPlugins = [remarkGfm];
const WIDGET_START = /^\s*\{\s*"type"\s*:\s*"(?:variants|choices|chart|steps)"/;
// rehype-highlight builds a new highlight.js instance (and recompiles every grammar) each time the
// plugin is attached, and react-markdown attaches plugins on every render. Build it once and hand
// the same transformer to every render.
const highlight = rehypeHighlight({ detect: true });
const rehypePlugins: Options["rehypePlugins"] = [() => highlight];
/** `openLine`: the line where a still-open code fence starts in this block, or -1. */
function makeComponents(openLine: number): Components {
  return {
    pre: ({ children }) => <>{children}</>,
    code: ({ className, children, node, ...props }) => {
      const block =
        /language-|hljs/.test(className || "") ||
        String(children).includes("\n");
      const incomplete = openLine >= 0 && node?.position?.start.line === openLine + 1;
      // Small models often label the widget's fence "json" (or nothing) instead of "ui": a block
      // that opens like a widget is read as one, and stays a code block if it doesn't fit.
      const widget =
        block &&
        (/\blanguage-ui\b/.test(className || "") ||
          (!/\blanguage-(?!json\b)/.test(className || "") &&
            WIDGET_START.test(textOf(node as HastNode | undefined))));
      if (widget)
        return (
          <UiFence
            source={textOf(node as HastNode | undefined)}
            incomplete={incomplete}
            fallback={
              <CodeBlock className={className} code={textOf(node as HastNode | undefined)}>
                {children}
              </CodeBlock>
            }
          />
        );
      if (block)
        return (
          <CodeBlock
            className={className}
            code={textOf(node as HastNode | undefined)}
            incomplete={incomplete}
          >
            {children}
          </CodeBlock>
        );
      return (
        <code
          className="rounded-[5px] bg-muted px-[5px] py-px font-mono text-[0.84em]"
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
    // remend turns a half-written image into a placeholder URL, which react-markdown empties.
    // eslint-disable-next-line @next/next/no-img-element -- model output, not our assets
    img: ({ src, alt }) => (src ? <img src={src} alt={alt ?? ""} /> : null),
  };
}
const components = makeComponents(-1);

const Block = memo(function Block({
  text,
  openLine = -1,
}: {
  text: string;
  openLine?: number;
}) {
  const open = openLine >= 0;
  const openComponents = useMemo(
    () => (open ? makeComponents(openLine) : components),
    [open, openLine],
  );
  return (
    <ReactMarkdown
      remarkPlugins={remarkPlugins}
      // An open fence renders as plain text: highlighting it on every token is the slow part, and
      // its colors would shift as the code grows.
      rehypePlugins={open ? undefined : rehypePlugins}
      components={openComponents}
    >
      {text}
    </ReactMarkdown>
  );
});

/** Closes the half-written syntax at the end of a streaming reply (**, `, ~~, [links]( and so on),
 *  so it doesn't flash as raw characters. Code fences are left open: CommonMark runs an unclosed
 *  fence to the end, and the block is marked unfinished instead. */
function repairTail(text: string) {
  return remend(text, { katex: false, linkMode: "text-only" });
}

export const Markdown = memo(function Markdown({
  text,
  streaming = false,
}: {
  text: string;
  streaming?: boolean;
}) {
  // Settled blocks keep their text, so memo skips them; only the growing last block re-renders.
  const blocks = splitBlocks(text);
  const lastIndex = blocks.length - 1;
  return (
    <div className="prose-chat">
      {blocks.map((b, i) => {
        if (i < lastIndex || !streaming) return <Block key={i} text={b} />;
        const openLine = openFenceLine(b);
        return openLine >= 0 ? (
          <Block key={i} text={b} openLine={openLine} />
        ) : (
          <Block key={i} text={repairTail(b)} />
        );
      })}
    </div>
  );
});
