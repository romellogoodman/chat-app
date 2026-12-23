"use client";
// The side panel for long text: a code block over LONG_BLOCK_LINES shows in the chat as a chip
// (BlockChip, drawn by markdown.tsx) and opens here, beside the thread, in a plain editor. What is
// changed here is saved into the reply itself, so it is what the model reads on the next turn.
import { lazy, Suspense, use, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Check, Copy, FileCode, X } from "lucide-react";
import { WidgetHostContext } from "@/components/gen-ui/context";
import type { PreviewKind } from "@/lib/html-frame";
import { codeFences } from "@/lib/markdown-blocks";
import { actions } from "@/lib/store";
import type { Message } from "@/lib/types";
import { cn, copyText } from "@/lib/utils";

// The frame's code is fetched the first time someone presses Preview.
const HtmlPreview = lazy(() => import("./html-preview"));

/** Which blocks can be previewed. */
export function previewKind(lang?: string): PreviewKind | null {
  const l = lang?.toLowerCase();
  return l === "html" || l === "svg" ? l : null;
}

/** Which block is open: the reply it is in and how its text starts (blocks have no ids), and
 *  whether it shows as a page. Kept here, so saving an edit (which can remount the panel) keeps it. */
type Open = { messageId: string; key: string; preview?: boolean } | null;
let open: Open = null;
const listeners = new Set<() => void>();
function setOpen(next: Open) {
  open = next;
  listeners.forEach((l) => l());
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
export function useOpenBlock() {
  return useSyncExternalStore(subscribe, () => open, () => null);
}
export const closeBlock = () => setOpen(null);

const KEY_CHARS = 200;
const keyOf = (code: string) => code.slice(0, KEY_CHARS).trimEnd();

const NAMES: Record<string, string> = {
  html: "HTML", css: "CSS", js: "JavaScript", javascript: "JavaScript", jsx: "JavaScript", ts: "TypeScript",
  typescript: "TypeScript", tsx: "TypeScript", py: "Python", python: "Python", json: "JSON", md: "Markdown",
  markdown: "Markdown", sh: "Shell", bash: "Shell", zsh: "Shell", sql: "SQL", yaml: "YAML", yml: "YAML",
  svg: "SVG", xml: "XML", txt: "Text", text: "Text",
};
function nameOf(lang?: string) {
  if (!lang) return "Text";
  return NAMES[lang.toLowerCase()] ?? lang;
}
const lineCount = (code: string) => code.replace(/\n$/, "").split("\n").length;

/** A long block's stand-in in the chat: what it is and how long, counting up while it's written. */
export function BlockChip({ code, lang, incomplete }: { code: string; lang?: string; incomplete?: boolean }) {
  const host = use(WidgetHostContext);
  const now = useOpenBlock();
  const on = Boolean(host && now && now.messageId === host.messageId && keyOf(code).startsWith(now.key));
  const lines = lineCount(code);
  return (
    <button
      type="button"
      data-block-chip
      aria-pressed={on}
      aria-busy={incomplete || undefined}
      onClick={() => host && setOpen(on ? null : { messageId: host.messageId, key: keyOf(code) })}
      className={cn(
        "not-prose my-4 flex w-full max-w-[380px] items-center gap-3 rounded-xl bg-card p-2.5 pr-4 text-left font-sans shadow-[0_0_0_1px_var(--raise-line),0_1px_3px_var(--lift)] outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50",
        on && "bg-muted",
      )}
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-well text-muted-foreground shadow-[inset_0_0_0_1px_var(--well-line)]">
        <FileCode className="size-[18px]" />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-sm leading-tight font-medium">{nameOf(lang)}</span>
        <span className="block text-xs text-faint">
          {incomplete ? "Writing… " : ""}
          {lines} {lines === 1 ? "line" : "lines"}
          {on ? " · open" : ""}
        </span>
      </span>
    </button>
  );
}

/** Puts `body` in place of the `index`th code block of a reply, in its text and in its parts. */
function withBlock(m: Message, index: number, body: string): Message {
  const f = codeFences(m.content)[index];
  if (!f) return m;
  const content = m.content.slice(0, f.start) + body + m.content.slice(f.end);
  let done = false;
  const parts = m.parts?.map((p) => {
    if (done || p.type !== "text" || !f.body || !p.text.includes(f.body)) return p;
    done = true;
    return { ...p, text: p.text.replace(f.body, () => body) };
  });
  return { ...m, content, ...(parts && { parts }) };
}

/**
 * The open block, beside the thread. While the reply is still being written it follows the text;
 * after that it is an editor, and edits are saved into the reply a moment after typing stops.
 */
export function TextPanel({
  chatId,
  message,
  blockKey,
  streaming,
  onClose,
}: {
  chatId: string;
  message: Message;
  /** How the block's text started when it was opened. */
  blockKey: string;
  streaming: boolean;
  onClose: () => void;
}) {
  const fences = codeFences(message.content);
  // Found once by how it starts, then held by position, which editing and streaming don't change.
  const [index] = useState(() => fences.findIndex((f) => f.body.startsWith(blockKey)));
  const fence = fences[index];
  // Agent runs keep their text in steps; those stay as written.
  const editable = !streaming && !message.steps;
  const [draft, setDraft] = useState<string | null>(null);
  const text = draft ?? fence?.body ?? "";
  // "Copied" only once the clipboard has taken it; a refusal says so on the same button.
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);

  // Follow the text down while it's written.
  useEffect(() => {
    if (streaming && area.current) area.current.scrollTop = area.current.scrollHeight;
  }, [streaming, text]);

  // Save a moment after typing stops, and when the panel goes away.
  const pending = useRef<string | null>(null);
  const save = () => {
    const body = pending.current;
    if (body === null) return;
    pending.current = null;
    actions.updateChat(chatId, (c) => ({
      ...c,
      messages: c.messages.map((m) => (m.id === message.id ? withBlock(m, index, body) : m)),
    }));
    // The chip finds its panel by how the text starts.
    if (open?.messageId === message.id) setOpen({ ...open, key: keyOf(body) });
  };
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });
  useEffect(() => {
    if (draft === null) return;
    const t = setTimeout(() => saveRef.current(), 500);
    return () => clearTimeout(t);
  }, [draft]);
  useEffect(() => () => saveRef.current(), []);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), copied === "yes" ? 1500 : 2500);
    return () => clearTimeout(t);
  }, [copied]);

  const shown = useOpenBlock()?.preview;
  if (!fence) return null;
  // Nothing runs while the reply is still being written.
  const kind = streaming ? null : previewKind(fence.lang);
  const previewing = kind !== null && Boolean(shown);
  const show = (preview: boolean) => {
    if (open) setOpen({ ...open, preview });
    save();
  };
  const lines = lineCount(text);
  const iconButton =
    "flex size-[30px] items-center justify-center rounded-lg text-faint outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50";
  return (
    <aside className="flex h-full w-[min(540px,48%)] shrink-0 flex-col bg-sidebar" aria-label={nameOf(fence.lang)}>
      <div className="flex h-[52px] shrink-0 items-center gap-2 pr-2.5 pl-4">
        <span className="text-sm font-medium">{nameOf(fence.lang)}</span>
        <span className="text-xs text-faint">
          {streaming && fence.open ? "Writing… " : ""}
          {lines} {lines === 1 ? "line" : "lines"}
        </span>
        <span className="flex-1" />
        {kind && (
          <div role="group" aria-label="View" className="flex rounded-lg bg-foreground/6 p-0.5 text-xs">
            {[false, true].map((preview) => (
              <button
                key={String(preview)}
                type="button"
                aria-pressed={previewing === preview}
                onClick={() => show(preview)}
                className="h-[26px] rounded-md px-2.5 text-faint outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-[0_0_0_1px_var(--raise-line)]"
              >
                {preview ? "Preview" : "Code"}
              </button>
            ))}
          </div>
        )}
        <button
          type="button"
          onClick={() => {
            void copyText(text).then((ok) => setCopied(ok ? "yes" : "no"));
          }}
          aria-label={copied === "yes" ? "Copied" : copied === "no" ? "Couldn't copy" : "Copy"}
          title={copied === "no" ? "Couldn't copy" : undefined}
          className={iconButton}
        >
          {copied === "yes" ? <Check className="size-4" /> : copied === "no" ? <X className="size-4" /> : <Copy className="size-4" />}
        </button>
        <button type="button" onClick={onClose} aria-label="Close" className={iconButton}>
          <X className="size-4" />
        </button>
      </div>
      {previewing ? (
        <div className="mx-3.5 min-h-0 flex-1 overflow-hidden rounded-xl bg-background shadow-[0_0_0_1px_var(--raise-line)]">
          <Suspense fallback={<p className="p-4 text-xs text-faint">Opening…</p>}>
            <HtmlPreview code={text} kind={kind} fill />
          </Suspense>
        </div>
      ) : (
        <textarea
          ref={area}
          aria-label={`${nameOf(fence.lang)}, ${editable ? "editable" : "read only"}`}
          value={text}
          readOnly={!editable}
          onChange={(e) => {
            pending.current = e.target.value;
            setDraft(e.target.value);
          }}
          spellCheck={false}
          wrap="off"
          className="mx-3.5 min-h-0 flex-1 resize-none overflow-auto rounded-xl bg-background p-4 font-mono text-[13px] leading-[1.6] shadow-[0_0_0_1px_var(--raise-line)] outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        />
      )}
      <p className="shrink-0 px-4 py-3 text-xs text-faint">
        {editable
          ? "Changes are saved into the reply, so the model sees your version from here on."
          : streaming
            ? "You can edit this once the reply is finished."
            : "This reply came from an agent run and stays as written."}
      </p>
    </aside>
  );
}
