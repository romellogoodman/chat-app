"use client";
// In the composer of every plain chat: a ring, how full the next send is. A project chat shows the
// numbers beside it ("7.4k / 32k"); a chat without a project shows the ring alone until it is near
// full. Its popover breaks it down: instructions, files sent, this chat, room for the reply; then
// files sent by name only and files left out; and the context size for the current model.
import { useEffect, useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { FileText, Pin } from "lucide-react";
import { contextLength, estimateTokens, replyRoom, reportedContextLength, shortTokens, type ContextItem, type ContextPlan } from "@/lib/context";
import { afterSummary, conversationTokens, promptTokens, summaryText } from "@/lib/compact";
import { memoryBlock } from "@/lib/memory";
import { projectContext } from "@/lib/projects";
import { actions } from "@/lib/store";
import type { ChatSummary, Message, Project, Settings } from "@/lib/types";
import { cn } from "@/lib/utils";

function Ring({ fill, warn }: { fill: number; warn: boolean }) {
  const r = 6.5;
  const c = 2 * Math.PI * r;
  return (
    <svg viewBox="0 0 16 16" className="size-4 -rotate-90" aria-hidden>
      <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeOpacity="0.18" strokeWidth="2" />
      <circle
        cx="8"
        cy="8"
        r={r}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeDasharray={`${Math.min(1, fill) * c} ${c}`}
        strokeLinecap="round"
        className={warn ? "text-amber-600 dark:text-amber-400" : ""}
      />
    </svg>
  );
}

function pin(project: Project, item: ContextItem) {
  const uploaded = project.files.find((f) => f.name === item.name);
  if (uploaded)
    actions.updateProject(project.id, (p) => ({
      ...p,
      files: p.files.map((f) => (f.id === uploaded.id ? { ...f, pinned: true } : f)),
    }));
  else actions.updateProject(project.id, (p) => ({ ...p, folderPins: [...new Set([...(p.folderPins ?? []), item.name])] }));
}

export function ContextMeter({
  project,
  settings,
  messages,
  summary,
  onOpenSettings,
}: {
  /** Missing in a chat without a project: the meter then shows the conversation alone. */
  project?: Project;
  settings: Settings;
  messages: Message[];
  /** The chat's summary, once its oldest messages were summarized for the model. */
  summary?: ChatSummary;
  /** Opens Settings › Model, where the context length is set. */
  onOpenSettings?: () => void;
}) {
  const [planned, setPlanned] = useState<{ projectId: string; plan: ContextPlan } | null>(null);
  const context = contextLength(settings);
  // What the next send carries of the conversation: the summary, if any, and the messages after it.
  const sent = afterSummary({ messages, summary });
  // Recount when the project, the model's context or the conversation's length changes.
  const count = sent.messages.length;
  useEffect(() => {
    if (!project) return;
    let live = true;
    projectContext(project, settings, [
      ...(sent.summary ? [{ content: summaryText(sent.summary.text) }] : []),
      ...sent.messages,
    ]).then(
      (plan) => live && setPlanned({ projectId: project.id, plan }),
      () => live && setPlanned(null),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- messages are counted, not watched
  }, [project, settings.model, settings.systemPrompt, settings.memory, settings.interactive, context, count]);

  const plan = project && planned?.projectId === project.id ? planned.plan : null;
  if (project && !plan) return null;
  const items = plan?.items ?? [];
  // The memory has its own row; the rest of the prompts count with the chat.
  const memoryTokens = estimateTokens(memoryBlock(settings));
  const chatTokens = promptTokens(settings) - memoryTokens + conversationTokens({ messages, summary });
  const summarized = sent.summary ? messages.length - sent.messages.length : 0;
  const reply = replyRoom(context);
  const sentFiles = items.filter((i) => i.status === "sent");
  const filesTokens = sentFiles.reduce((n, i) => n + i.tokens, 0);
  const used = (plan?.tokens ?? 0) + memoryTokens + chatTokens;
  const byName = items.filter((i) => !i.pinned && i.status === "listed");
  // Pinned files that couldn't be read are told apart from the ones there was no room for.
  const unread = items.filter((i) => i.unreadable);
  const leftOut = items.filter((i) => !i.unreadable && i.pinned && i.status !== "sent");
  // The list of names has a small fixed share, so a big folder always has some past it: no warning.
  const unnamed = items.filter((i) => !i.unreadable && !i.pinned && i.status === "left");
  const warn = leftOut.length > 0 || unread.length > 0 || used + reply > context;
  // Without a project there is little to say until the chat is most of the way there.
  const numbers = Boolean(project) || warn || used + reply > context * 0.8;
  const source =
    settings.contextLengths?.[settings.model || "*"] !== undefined
      ? "set in Settings"
      : reportedContextLength(settings) !== undefined
        ? "as the server reports it"
        : "a guess (the server doesn't say)";
  const seg = (n: number) => `${Math.max(0, Math.min(100, (n / context) * 100))}%`;

  const row = (swatch: string, label: React.ReactNode, tokens: number, extra?: React.ReactNode) => (
    <li className="flex items-center gap-2 py-1">
      <span className={cn("size-2 shrink-0 rounded-[2px]", swatch)} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="shrink-0 text-xs text-faint tabular-nums">{shortTokens(tokens)}</span>
      {extra}
    </li>
  );

  return (
    <Popover.Root>
      <Popover.Trigger
        className={cn(
          "flex h-8 items-center gap-1.5 rounded-lg px-[9px] text-sm whitespace-nowrap outline-none hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-ring/50 data-[popup-open]:bg-foreground/6",
          warn ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground",
        )}
        aria-label={`Context: ${shortTokens(used)} of ${shortTokens(context)} tokens`}
      >
        <Ring fill={used / context} warn={warn} />
        {numbers && `${shortTokens(used)} / ${shortTokens(context)}`}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={8} className="z-50">
          <Popover.Popup className="w-[380px] rounded-2xl bg-popover p-4 text-sm text-popover-foreground shadow-[0_12px_32px_rgb(0_0_0/0.12)] ring-1 ring-foreground/10 outline-none dark:shadow-[0_12px_32px_rgb(0_0_0/0.45)]">
            <div className="flex items-baseline justify-between">
              <span className="font-medium">Context</span>
              <span className="text-xs text-faint">
                {settings.model || "the loaded model"} · {context.toLocaleString()} tokens
              </span>
            </div>
            <div className="mt-2.5 flex h-2 overflow-hidden rounded-full bg-foreground/8" aria-hidden>
              {memoryTokens > 0 && <span className="bg-foreground/80" style={{ width: seg(memoryTokens) }} />}
              {plan && <span className="bg-foreground" style={{ width: seg(plan.instructionsTokens) }} />}
              {plan && <span className="border-l border-popover bg-foreground/60" style={{ width: seg(filesTokens) }} />}
              <span className="border-l border-popover bg-foreground/35" style={{ width: seg(chatTokens) }} />
              <span
                className="border-l border-popover bg-[repeating-linear-gradient(135deg,var(--faint)_0_2px,transparent_2px_5px)] opacity-60"
                style={{ width: seg(reply) }}
              />
            </div>
            <p className="mt-3 text-xs text-faint">Sent</p>
            <ul>
              {memoryTokens > 0 && row("bg-foreground/80", "About you", memoryTokens)}
              {plan && row("bg-foreground", "Instructions", plan.instructionsTokens)}
              {sentFiles.length > 0 &&
                row(
                  "bg-foreground/60",
                  sentFiles.map((f) => f.name).join(", "),
                  filesTokens,
                  <Pin className="size-3 shrink-0 text-faint" />,
                )}
              {row(
                "bg-foreground/35",
                summarized
                  ? `A summary of ${summarized} messages, then ${sent.messages.length} in full`
                  : `This chat, ${messages.length} ${messages.length === 1 ? "message" : "messages"}`,
                chatTokens,
              )}
              {row("bg-foreground/15", "Room kept for the reply", reply)}
            </ul>
            {byName.length > 0 && (
              <>
                <p className="mt-2 text-xs text-faint">By name only · the model can ask for them</p>
                <ul className="max-h-28 overflow-y-auto">
                  {byName.slice(0, 50).map((i) => (
                    <li key={i.name} className="flex items-center gap-2 py-1">
                      <FileText className="size-3.5 shrink-0 text-faint" />
                      <span className="min-w-0 flex-1 truncate">{i.name}</span>
                      <span className="shrink-0 text-xs text-faint">{shortTokens(i.tokens)}</span>
                    </li>
                  ))}
                  {byName.length > 50 && <li className="py-1 text-xs text-faint">… and {byName.length - 50} more</li>}
                </ul>
              </>
            )}
            {unread.length > 0 && (
              <>
                <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
                  Left out · couldn&apos;t be read. Check that {unread.length === 1 ? "it's" : "they're"} still there, or unpin{" "}
                  {unread.length === 1 ? "it" : "them"}.
                </p>
                <ul className="max-h-28 overflow-y-auto">
                  {unread.slice(0, 50).map((i) => (
                    <li key={i.name} className="flex items-center gap-2 py-1">
                      <FileText className="size-3.5 shrink-0 text-faint" />
                      <span className="min-w-0 flex-1 truncate">{i.name}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {leftOut.length > 0 && (
              <>
                <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">Left out · didn&apos;t fit</p>
                <ul className="max-h-28 overflow-y-auto">
                  {leftOut.slice(0, 50).map((i) => (
                    <li key={i.name} className="flex items-center gap-2 py-1">
                      <FileText className="size-3.5 shrink-0 text-faint" />
                      <span className="min-w-0 flex-1 truncate">{i.name}</span>
                      <span className="shrink-0 text-xs text-faint">{shortTokens(i.tokens)}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {unnamed.length > 0 && (
              <>
                <p className="mt-2 text-xs text-faint">Not sent or named · pin a file to send it</p>
                <ul className="max-h-28 overflow-y-auto">
                  {unnamed.slice(0, 50).map((i) => (
                    <li key={i.name} className="flex items-center gap-2 py-1">
                      <FileText className="size-3.5 shrink-0 text-faint" />
                      <span className="min-w-0 flex-1 truncate">{i.name}</span>
                      <button
                        type="button"
                        onClick={() => project && pin(project, i)}
                        className="flex items-center gap-1 rounded-md px-1 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                      >
                        <Pin className="size-3" /> Pin
                      </button>
                    </li>
                  ))}
                  {unnamed.length > 50 && <li className="py-1 text-xs text-faint">… and {unnamed.length - 50} more</li>}
                </ul>
              </>
            )}
            <div className="mt-3 border-t border-foreground/8 pt-3">
              <p className="text-xs text-faint">
                Context size {shortTokens(context)}, {source}
                {onOpenSettings && (
                  <>
                    {" · "}
                    <button
                      type="button"
                      onClick={onOpenSettings}
                      className="underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                      Change in Settings
                    </button>
                  </>
                )}
              </p>
              <p className="mt-2 text-xs text-faint">
                Counted at about 4 characters a token. When a chat no longer fits, its oldest messages are
                summarized for the model; you still see them all.
              </p>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
