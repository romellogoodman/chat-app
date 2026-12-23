"use client";
// The Projects page (?projects): a two-column grid of cards with a search box, sorted by activity.
// Only drawn after the page has loaded (it's opened from the sidebar or the address), so reading
// the clock for "Updated …" is fine here.
import { ChevronDown, Folder, Pin, Plus, Search } from "lucide-react";
import { useState } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { tildePath } from "@/lib/format";
import type { Chat, Project } from "@/lib/types";
import { ProjectMark } from "./project-mark";
import { when } from "./project-home";

type Sort = "activity" | "name" | "created";
const SORTS: Record<Sort, string> = { activity: "Activity", name: "Name", created: "Date created" };

export function ProjectsPage({
  projects,
  chats,
  onOpen,
  onNew,
}: {
  projects: Project[];
  chats: Chat[];
  onOpen: (id: string) => void;
  onNew: () => void;
}) {
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<Sort>("activity");
  const stats = new Map<string, { count: number; last: number }>();
  for (const c of chats) {
    if (!c.projectId) continue;
    const s = stats.get(c.projectId) ?? { count: 0, last: 0 };
    s.count++;
    s.last = Math.max(s.last, c.updatedAt);
    stats.set(c.projectId, s);
  }
  const activity = (p: Project) => Math.max(p.updatedAt, stats.get(p.id)?.last ?? 0);
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = projects
    .filter((p) => {
      const text = `${p.name} ${p.description ?? ""}`.toLowerCase();
      return terms.every((t) => text.includes(t));
    })
    .sort((a, b) =>
      sort === "name"
        ? a.name.localeCompare(b.name)
        : sort === "created"
          ? b.createdAt - a.createdAt
          : activity(b) - activity(a),
    );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[820px] px-6 pt-6 pb-12">
        <div className="flex items-center gap-3">
          <h1 className="flex-1 text-[28px] font-semibold tracking-tight">Projects</h1>
          <button
            type="button"
            onClick={onNew}
            className="flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-sm font-medium text-primary-foreground outline-none hover:bg-primary/85 focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <Plus className="size-4" /> New project
          </button>
        </div>
        {projects.length > 0 && (
          <>
            <label className="mt-6 flex h-11 items-center gap-2.5 rounded-xl border border-input bg-background px-3.5 focus-within:border-ring">
              <Search className="size-[18px] shrink-0 text-faint" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search projects"
                aria-label="Search projects"
                className="min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-faint"
              />
            </label>
            <div className="mt-4 mb-2.5 flex items-center justify-between text-[13px] text-muted-foreground">
              <span>
                {shown.length} {shown.length === 1 ? "project" : "projects"}
              </span>
              <DropdownMenu>
                <DropdownMenuTrigger className="flex items-center gap-1 rounded-md px-1 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
                  Sort by <span className="font-medium text-foreground">{SORTS[sort]}</span>
                  <ChevronDown className="size-3.5" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-auto">
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>Sort by</DropdownMenuLabel>
                    <DropdownMenuRadioGroup value={sort} onValueChange={(v) => setSort(v as Sort)}>
                      {(Object.keys(SORTS) as Sort[]).map((s) => (
                        <DropdownMenuRadioItem key={s} value={s}>
                          {SORTS[s]}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </>
        )}
        {projects.length === 0 ? (
          <div className="mt-10 rounded-2xl border border-dashed border-foreground/15 px-6 py-12 text-center">
            <p className="text-[15px] font-medium">No projects yet</p>
            <p className="mx-auto mt-1.5 max-w-sm text-sm text-muted-foreground">
              A project gives its chats the same instructions and files
              {typeof window !== "undefined" && window.chatAppDesktop?.pickProjectFolder ? ", or a folder on this Mac" : ""}.
            </p>
            <button
              type="button"
              onClick={onNew}
              className="mt-5 inline-flex h-9 items-center gap-1.5 rounded-full border border-input px-4 text-sm outline-none hover:bg-foreground/4 focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <Plus className="size-4" /> New project
            </button>
          </div>
        ) : shown.length === 0 ? (
          <p className="py-10 text-center text-sm text-faint">No projects match “{q.trim()}”.</p>
        ) : (
          <ul className="grid gap-3 sm:grid-cols-2">
            {shown.map((p) => {
              const count = stats.get(p.id)?.count ?? 0;
              return (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => onOpen(p.id)}
                    className="flex h-full w-full flex-col rounded-xl border border-foreground/10 bg-background p-4 text-left outline-none transition-colors hover:border-foreground/20 hover:bg-foreground/[0.015] focus-visible:ring-2 focus-visible:ring-ring/50"
                  >
                    <span className="flex w-full items-center gap-2.5">
                      <ProjectMark project={p} size="md" />
                      <span className="min-w-0 flex-1 truncate text-[15px] font-medium">{p.name}</span>
                      {p.pinnedAt && <Pin className="size-3.5 shrink-0 fill-current text-faint" aria-label="Pinned" />}
                    </span>
                    <span className="mt-2 line-clamp-2 min-h-[2lh] text-sm leading-normal text-muted-foreground">
                      {p.description || (p.instructions.trim() ? p.instructions.trim() : "")}
                    </span>
                    <span className="mt-3 flex w-full items-center gap-2 text-xs text-faint">
                      <span className="flex-1 truncate">
                        {count} {count === 1 ? "chat" : "chats"} · Updated {when(activity(p)).replace("Just now", "just now")}
                      </span>
                      {p.folder && (
                        <span className="flex min-w-0 max-w-[55%] items-center gap-1 rounded-md bg-foreground/5 px-1.5 py-0.5 font-mono text-xs text-muted-foreground" title={p.folder}>
                          <Folder className="size-3 shrink-0" />
                          <span className="truncate">{tildePath(p.folder)}</span>
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
