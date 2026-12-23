"use client";
// Search (the sidebar's row, or ⌘K): keyword search over chat titles and message text
// (src/lib/search.ts). With nothing typed it lists recent chats. ↑↓ move, Enter opens.
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Bot, MessageSquare, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { savedChats } from "@/lib/store";
import { requestJump } from "@/lib/jump";
import { indexChats, queryTerms, searchChats, type SearchEntry, type SearchHit } from "@/lib/search";
import type { Project } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ProjectMark } from "./project-mark";

export function SearchDialog({
  open,
  onOpenChange,
  projects,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: Project[];
  onSelect: (chatId: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="top-[12vh] max-h-[min(560px,76vh)] translate-y-0 grid-rows-[auto_1fr] gap-0 overflow-hidden p-0 sm:max-w-[620px]"
      >
        {open && (
          <SearchBody
            projects={projects}
            onSelect={(id) => {
              onOpenChange(false);
              onSelect(id);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function SearchBody({ projects, onSelect }: { projects: Project[]; onSelect: (chatId: string) => void }) {
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const list = useRef<HTMLUListElement>(null);
  // The chats as they are when the box opens; its text is lower-cased and joined once.
  const [chats] = useState(() => savedChats());
  // Their searchable text, made once per opening: on the first search, or just after the box paints.
  const [made] = useState(() => ({ entries: null as SearchEntry[] | null }));
  const entries = () => (made.entries ??= indexChats(chats));
  // The box opens without waiting for the index (it lists recent chats until something is typed);
  // the index is made just after it paints, usually before the first key.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => (timer = setTimeout(entries)));
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- entries reads the same chats
  }, [chats]);
  const hits: SearchHit[] = useMemo(
    () =>
      q.trim()
        ? searchChats(entries(), q)
        : [...chats].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 12).map((chat) => ({ chat, inTitle: false })),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- entries reads the same chats
    [q, chats],
  );
  // A hit found in a message opens there: the thread reads this once the chat is drawn.
  const choose = (hit: SearchHit) => {
    if (hit.messageId) requestJump({ chatId: hit.chat.id, messageId: hit.messageId, terms: queryTerms(q) });
    onSelect(hit.chat.id);
  };
  const byId = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const current = Math.min(index, Math.max(0, hits.length - 1));

  useEffect(() => {
    list.current?.querySelector(`[data-index="${current}"]`)?.scrollIntoView({ block: "nearest" });
  }, [current]);

  return (
    <>
      <div className="flex items-center gap-2.5 border-b border-foreground/8 px-4">
        <Search className="size-[18px] shrink-0 text-faint" />
        <DialogPrimitive.Title className="sr-only">Search chats</DialogPrimitive.Title>
        <input
          autoFocus
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setIndex(Math.min(current + 1, hits.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setIndex(Math.max(current - 1, 0));
            } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              const hit = hits[current];
              if (hit) choose(hit);
            }
          }}
          placeholder="Search chats"
          aria-label="Search chats"
          role="combobox"
          aria-expanded
          aria-controls="search-results"
          aria-activedescendant={hits[current] ? `search-hit-${current}` : undefined}
          className="h-[52px] min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint"
        />
        <kbd className="shrink-0 rounded-md bg-foreground/6 px-1.5 py-0.5 font-sans text-[11px] text-faint">Esc</kbd>
      </div>
      <div className="min-h-0 overflow-y-auto p-2">
        {!q.trim() && hits.length > 0 && <p className="px-2.5 pt-1 pb-1.5 text-xs font-medium text-faint">Recent</p>}
        {hits.length === 0 ? (
          <p className="px-3 py-8 text-center text-sm text-faint">
            {q.trim() ? `No chats with “${q.trim()}”.` : "No chats yet."}
          </p>
        ) : (
          <ul id="search-results" role="listbox" aria-label="Chats" ref={list}>
            {hits.map((hit, i) => {
              const project = hit.chat.projectId ? byId.get(hit.chat.projectId) : undefined;
              return (
                <li
                  key={hit.chat.id}
                  id={`search-hit-${i}`}
                  data-index={i}
                  role="option"
                  aria-selected={i === current}
                  onMouseMove={() => i !== current && setIndex(i)}
                  onClick={() => choose(hit)}
                  className={cn(
                    "flex cursor-default items-start gap-3 rounded-lg px-2.5 py-2",
                    i === current && "bg-foreground/6",
                  )}
                >
                  {hit.chat.agent ? (
                    <Bot className="mt-0.5 size-4 shrink-0 text-faint" />
                  ) : (
                    <MessageSquare className="mt-0.5 size-4 shrink-0 text-faint" />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-2">
                      <span className="truncate text-sm">
                        {hit.inTitle ? <Marked text={hit.chat.title} q={q} /> : hit.chat.title}
                      </span>
                      {project && (
                        <span className="flex shrink-0 items-center gap-1.5 text-xs text-faint">
                          <ProjectMark project={project} size="sm" className="size-3.5 rounded-[4px] text-[7px] [&_svg]:size-2.5" />
                          <span className="max-w-32 truncate">{project.name}</span>
                        </span>
                      )}
                    </span>
                    {hit.snippet && (
                      <span className="mt-0.5 line-clamp-2 block text-[13px] leading-snug text-muted-foreground">
                        <Snippet {...hit.snippet} />
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}

const mark = "rounded-[3px] bg-amber-300/45 text-foreground dark:bg-amber-400/25";

function Snippet({ text, marks }: { text: string; marks: [number, number][] }) {
  const out: React.ReactNode[] = [];
  let at = 0;
  for (const [s, e] of marks) {
    if (s < at) continue;
    out.push(text.slice(at, s), <mark key={s} className={mark}>{text.slice(s, e)}</mark>);
    at = e;
  }
  out.push(text.slice(at));
  return <>{out}</>;
}

/** The title with the query's words marked where they start a word. */
function Marked({ text, q }: { text: string; q: string }) {
  const terms = q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const marks: [number, number][] = [];
  for (const t of terms) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "giu");
    for (const m of text.matchAll(re)) marks.push([m.index, m.index + t.length]);
  }
  marks.sort((a, b) => a[0] - b[0]);
  return <Snippet text={text} marks={marks} />;
}
