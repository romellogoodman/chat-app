"use client";
// In the composer of a project chat: a ring with "7.4k / 32k", how full the next send is. Its
// popover breaks it down: instructions, files sent, this chat, room for the reply; then files
// sent by name only and files left out; and the context size for the current model.
import { useEffect, useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { FileText, Pin } from "lucide-react";
import { CONTEXT_CHOICES, contextLength, replyRoom, shortTokens, type ContextItem, type ContextPlan } from "@/lib/context";
import { historyTokens, projectContext } from "@/lib/projects";
import { actions } from "@/lib/store";
import type { Message, Project, Settings } from "@/lib/types";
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
}: {
  project: Project;
  settings: Settings;
  messages: Message[];
}) {
  const [plan, setPlan] = useState<ContextPlan | null>(null);
  const context = contextLength(settings);
  // Recount when the project, the model's context or the conversation's length changes.
  const count = messages.length;
  useEffect(() => {
    let live = true;
    projectContext(project, settings, messages).then(
      (p) => live && setPlan(p),
      () => live && setPlan(null),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- messages are counted, not watched
  }, [project, settings.model, settings.systemPrompt, context, count]);

  if (!plan) return null;
  const chatTokens = historyTokens(settings, messages);
  const reply = replyRoom(context);
  const sentFiles = plan.items.filter((i) => i.status === "sent");
  const filesTokens = sentFiles.reduce((n, i) => n + i.tokens, 0);
  const used = plan.tokens + chatTokens;
  const byName = plan.items.filter((i) => !i.pinned && i.status === "listed");
  const leftOut = plan.items.filter((i) => (i.pinned && i.status !== "sent") || i.status === "left");
  const warn = leftOut.length > 0 || used + reply > context;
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
        {shortTokens(used)} / {shortTokens(context)}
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
              <span className="bg-foreground" style={{ width: seg(plan.instructionsTokens) }} />
              <span className="border-l border-popover bg-foreground/60" style={{ width: seg(filesTokens) }} />
              <span className="border-l border-popover bg-foreground/35" style={{ width: seg(chatTokens) }} />
              <span
                className="border-l border-popover bg-[repeating-linear-gradient(135deg,var(--faint)_0_2px,transparent_2px_5px)] opacity-60"
                style={{ width: seg(reply) }}
              />
            </div>
            <p className="mt-3 text-xs text-faint">Sent</p>
            <ul>
              {row("bg-foreground", "Instructions", plan.instructionsTokens)}
              {sentFiles.length > 0 &&
                row(
                  "bg-foreground/60",
                  sentFiles.map((f) => f.name).join(", "),
                  filesTokens,
                  <Pin className="size-3 shrink-0 text-faint" />,
                )}
              {row("bg-foreground/35", `This chat, ${messages.length} ${messages.length === 1 ? "message" : "messages"}`, chatTokens)}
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
            {leftOut.length > 0 && (
              <>
                <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">Left out · didn&apos;t fit</p>
                <ul className="max-h-28 overflow-y-auto">
                  {leftOut.slice(0, 50).map((i) => (
                    <li key={i.name} className="flex items-center gap-2 py-1">
                      <FileText className="size-3.5 shrink-0 text-faint" />
                      <span className="min-w-0 flex-1 truncate">{i.name}</span>
                      <span className="shrink-0 text-xs text-faint">{shortTokens(i.tokens)}</span>
                      {!i.pinned && (
                        <button
                          type="button"
                          onClick={() => pin(project, i)}
                          className="flex items-center gap-1 rounded-md px-1 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                        >
                          <Pin className="size-3" /> Pin
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
            <div className="mt-3 border-t border-foreground/8 pt-3">
              <div className="flex flex-wrap items-center gap-1">
                <span className="mr-1 text-xs text-faint">Context size</span>
                {CONTEXT_CHOICES.map((n) => (
                  <button
                    key={n}
                    type="button"
                    aria-pressed={n === context}
                    onClick={() =>
                      actions.setSettings({ contextLengths: { ...settings.contextLengths, [settings.model || "*"]: n } })
                    }
                    className={cn(
                      "rounded-md px-1.5 py-0.5 text-xs outline-none hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-ring/50",
                      n === context ? "bg-foreground/8 text-foreground" : "text-muted-foreground",
                    )}
                  >
                    {shortTokens(n)}
                  </button>
                ))}
              </div>
              <p className="mt-2 text-xs text-faint">
                Counted at about 4 characters a token. A bigger model or a new chat makes room.
              </p>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
