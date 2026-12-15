"use client";
// A project's page (?project=<id>, option A): its mark, name and description, a composer for a new
// chat in it, its chats on the left, and a rail on the right with what every chat gets: its
// instructions, files (pin, add, remove) and, on desktop, its folder.
import { useEffect, useRef, useState } from "react";
import { Bot, ExternalLink, FileText, FolderOpen, GitBranch, MessageSquare, Pencil, Pin, Plus, Search, X } from "lucide-react";
import type { AgentPreflight, ProjectFolderListing } from "../../../desktop/bridge";
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "@/components/ui/popover";
import { ACCEPT } from "@/lib/attachments";
import { CANT_OPEN_FOLDER } from "@/lib/messages";
import type { Chat, Project } from "@/lib/types";
import { cn } from "@/lib/utils";
import type { RefusedFile } from "@/lib/project-files";
import { addFilesTo, RefusedFiles, removeFileFrom, toggleFilePin, toggleFolderPin } from "./project-form";
import { ProjectMark } from "./project-mark";

/** "12 min ago", "Yesterday", "Tue", "Dec 6". Reads the clock: only for pages drawn after load. */
export function when(t: number) {
  const now = Date.now();
  const min = Math.round((now - t) / 60_000);
  if (min < 1) return "Just now";
  if (min < 60) return `${min} min ago`;
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  if (t >= startOfToday) return `${Math.round(min / 60)} h ago`;
  if (t >= startOfToday - 86_400_000) return "Yesterday";
  if (t >= startOfToday - 6 * 86_400_000) return new Date(t).toLocaleDateString([], { weekday: "short" });
  return new Date(t).toLocaleDateString([], { month: "short", day: "numeric" });
}

function size(bytes: number) {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function subtitle(c: Chat) {
  if (!c.agent) return "";
  const runs = c.messages.filter((m) => m.run);
  const changed = new Set(runs.flatMap((m) => (m.run?.undone ? [] : (m.run?.changes ?? []).map((f) => f.path))));
  return `Agent · ${changed.size ? `${changed.size} ${changed.size === 1 ? "file" : "files"} changed` : "no changes"}`;
}

const panel = "rounded-xl bg-well p-3.5";
const panelHead = "mb-2 flex items-center justify-between text-[13px] font-medium text-muted-foreground";
const panelAction =
  "flex items-center gap-1 rounded-md px-1 text-xs font-normal text-faint outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 [&_svg]:size-3";

export function ProjectHome({
  project,
  chats,
  composer,
  onNotice,
  preflight,
  onSelect,
  onEdit,
  refusedOnCreate,
  onRefusedShown,
}: {
  project: Project;
  /** Uploads the New project form couldn't take: shown here once, after it's made. */
  refusedOnCreate?: RefusedFile[];
  onRefusedShown?: () => void;
  chats: Chat[];
  composer: React.ReactNode;
  /** Says why something on this page couldn't be done, on the line under the message box. */
  onNotice: (message: string) => void;
  preflight: AgentPreflight | null;
  onSelect: (id: string) => void;
  onEdit: () => void;
}) {
  const pinned = project.files.filter((f) => f.pinned);
  const folderPins = project.folderPins ?? [];
  const desktop = typeof window !== "undefined" && Boolean(window.chatAppDesktop?.pickProjectFolder);
  const git = preflight?.git;
  const upload = useRef<HTMLInputElement>(null);
  const [refused, setRefused] = useState<RefusedFile[]>(refusedOnCreate ?? []);
  useEffect(() => {
    if (refusedOnCreate?.length) onRefusedShown?.();
  }, [refusedOnCreate, onRefusedShown]);
  const [allFiles, setAllFiles] = useState(false);
  const FILES_SHOWN = 8;
  const fileCount = project.files.length + folderPins.length;
  const pinButton = "flex size-6 shrink-0 items-center justify-center rounded-md outline-none hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-ring/50";
  const removeButton = cn(pinButton, "text-faint opacity-0 group-hover/file:opacity-100 focus-visible:opacity-100 hover:text-foreground");
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-[948px] px-6 pt-6 pb-10">
        <h1 className="flex items-center gap-3 text-[28px] font-semibold tracking-tight">
          <ProjectMark project={project} size="lg" />
          <span className="truncate">{project.name}</span>
        </h1>
        {project.description && <p className="mt-2 text-[15px] text-muted-foreground">{project.description}</p>}
        <div className="mt-5">{composer}</div>

        <div className="mt-6 grid gap-6 md:grid-cols-[1fr_300px]">
          <section aria-label="Chats in this project">
            <div className="flex items-center justify-between border-b border-foreground/8 pb-2 text-[13px] font-medium text-muted-foreground">
              Chats <span className="font-normal text-faint">{chats.length}</span>
            </div>
            {chats.length === 0 ? (
              <p className="py-4 text-sm text-faint">Chats you start here show up here.</p>
            ) : (
              <ul>
                {chats.map((c) => {
                  const sub = subtitle(c);
                  return (
                    <li key={c.id} className="border-b border-foreground/8">
                      <button
                        type="button"
                        onClick={() => onSelect(c.id)}
                        className="flex w-full items-start gap-3 rounded-md px-1 py-3 text-left outline-none hover:bg-foreground/3 focus-visible:ring-2 focus-visible:ring-ring/50"
                      >
                        {c.agent ? (
                          <Bot className="mt-0.5 size-4 shrink-0 text-faint" />
                        ) : (
                          <MessageSquare className="mt-0.5 size-4 shrink-0 text-faint" />
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px]">{c.title}</span>
                          {sub && <span className="block truncate text-xs text-faint">{sub}</span>}
                        </span>
                        <span className="shrink-0 text-xs text-faint">{when(c.updatedAt)}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <div className="flex flex-col gap-3">
            <section className={panel} aria-label="Instructions">
              <div className={panelHead}>
                Instructions
                <button type="button" onClick={onEdit} className={panelAction}>
                  <Pencil /> Edit
                </button>
              </div>
              <p className={cn("line-clamp-6 text-[13px] leading-relaxed whitespace-pre-wrap", !project.instructions.trim() && "text-faint")}>
                {project.instructions.trim() || "None yet. Tell the model how to work in this project."}
              </p>
            </section>

            <section className={panel} aria-label="Files">
              <div className={panelHead}>
                Files
                <span className="flex items-center gap-1">
                  {project.folder && <FolderPicker project={project} />}
                  <button type="button" onClick={() => upload.current?.click()} className={panelAction}>
                    <Plus /> Add
                  </button>
                </span>
                <input
                  ref={upload}
                  type="file"
                  multiple
                  accept={ACCEPT}
                  className="hidden"
                  data-testid="rail-file-input"
                  onChange={(e) => {
                    const files = [...(e.target.files ?? [])];
                    e.target.value = "";
                    void addFilesTo(project.id, files).then(setRefused);
                  }}
                />
              </div>
              {fileCount === 0 ? (
                <p className="text-[13px] text-faint">No files yet.</p>
              ) : (
                <ul className="-mx-1 flex flex-col">
                  {[
                    ...folderPins.map((p) => ({ key: `folder:${p}`, name: p, size: undefined as number | undefined, pinned: true, folder: true, id: p })),
                    ...project.files.map((f) => ({ key: f.id, name: f.name, size: f.size as number | undefined, pinned: f.pinned, folder: false, id: f.id })),
                  ]
                    .slice(0, allFiles ? undefined : FILES_SHOWN)
                    .map((f) => (
                      <li key={f.key} className="group/file flex h-7 items-center gap-2 rounded-md pl-1 text-[13px] hover:bg-foreground/4">
                        <FileText className="size-3.5 shrink-0 text-faint" />
                        <span className={cn("min-w-0 flex-1 truncate", !f.pinned && "text-muted-foreground")} title={f.name}>
                          {f.name}
                        </span>
                        {f.size !== undefined && <span className="shrink-0 text-xs text-faint">{size(f.size)}</span>}
                        <button
                          type="button"
                          onClick={() => (f.folder ? toggleFolderPin(project.id, f.id) : toggleFilePin(project.id, f.id))}
                          aria-label={f.pinned ? `Don't always send ${f.name}` : `Always send ${f.name}`}
                          aria-pressed={f.pinned}
                          title={f.pinned ? "Goes with every chat" : "Listed by name only"}
                          className={cn(pinButton, f.pinned ? "text-muted-foreground" : "text-faint/50 hover:text-muted-foreground")}
                        >
                          <Pin className={cn("size-3", f.pinned && "fill-current")} />
                        </button>
                        {f.folder ? (
                          // Folder files are unpinned, not removed: keeps the pins in one column.
                          <span className="size-6 shrink-0" />
                        ) : (
                          <button type="button" onClick={() => removeFileFrom(project.id, f.id)} aria-label={`Remove ${f.name}`} className={removeButton}>
                            <X className="size-3" />
                          </button>
                        )}
                      </li>
                    ))}
                </ul>
              )}
              {fileCount > FILES_SHOWN && (
                <button type="button" onClick={() => setAllFiles((a) => !a)} className="mt-1 text-xs text-faint hover:text-foreground">
                  {allFiles ? "Show fewer" : `Show all ${fileCount}`}
                </button>
              )}
              <RefusedFiles refused={refused} onDismiss={() => setRefused([])} className="mt-2" />
              <p className="mt-2 text-xs text-faint">
                {pinned.length + folderPins.length} pinned go with every chat
                {project.files.length - pinned.length > 0 ? ` · ${project.files.length - pinned.length} by name only` : ""}
                {project.folder ? "" : desktop ? " · copies kept in the app" : " · kept in this browser"}
              </p>
            </section>

            {desktop ? (
              <section className={panel} aria-label="Folder">
                <div className={panelHead}>
                  Folder
                  {project.folder ? (
                    <button type="button" onClick={() => void window.chatAppDesktop?.openProjectFolder?.(project.id).catch(() => onNotice(CANT_OPEN_FOLDER))} className={panelAction}>
                      <ExternalLink /> Open in Finder
                    </button>
                  ) : (
                    <span className="text-xs font-normal text-faint">optional</span>
                  )}
                </div>
                {project.folder ? (
                  <>
                    <p className="flex items-center gap-2 text-[13px]">
                      <FolderOpen className="size-3.5 shrink-0 text-faint" />
                      <span className="truncate" title={project.folder}>
                        {project.folder.replace(/^\/Users\/[^/]+/, "~")}
                      </span>
                    </p>
                    {git && (
                      <p className="mt-1.5 flex items-center gap-2 text-[13px] text-muted-foreground">
                        <GitBranch className="size-3.5 shrink-0 text-faint" />
                        {git.repo
                          ? `${git.branch ?? "detached"} · ${git.changed ? `${git.changed} uncommitted` : "clean"} · ${git.files} files`
                          : "Not a git repository"}
                      </p>
                    )}
                    <p className="mt-2 text-xs text-faint">Read live from disk. Agents work here.</p>
                  </>
                ) : (
                  <>
                    <p className="text-[13px] text-faint">
                      No folder. Link one to read files live from disk and to run agent chats in it.
                    </p>
                    <button
                      type="button"
                      onClick={onEdit}
                      className="mt-2 flex items-center gap-1.5 rounded-md text-[13px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                      <FolderOpen className="size-3.5" /> Choose folder…
                    </button>
                  </>
                )}
              </section>
            ) : (
              <p className="px-1 text-xs text-faint">Folders and agent chats are in the Mac app.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** "From folder": the folder's files (git's view: what .gitignore leaves out isn't listed) in a
 *  searchable list, to pin or unpin without leaving the page. ↑/↓ move through it; Enter in the
 *  search pins or unpins the first match. */
function FolderPicker({ project }: { project: Project }) {
  const [open, setOpen] = useState(false);
  const [listing, setListing] = useState<ProjectFolderListing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const list = useRef<HTMLUListElement>(null);
  const pins = new Set(project.folderPins ?? []);
  // The pins as it opened: those sort first, and rows don't jump while you pin and unpin.
  const [pinnedFirst, setPinnedFirst] = useState<Set<string>>(new Set());

  // Read fresh each time it opens: the folder changes under the app.
  const load = () => {
    const desktop = window.chatAppDesktop;
    if (!desktop?.listProjectFiles) return setError("Folders need the Mac app.");
    setError(null);
    desktop.listProjectFiles(project.id).then(setListing, (e: Error) =>
      setError(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "")),
    );
  };

  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (listing?.files ?? []).filter((f) => terms.every((t) => f.path.toLowerCase().includes(t)));
  // Pinned first (they're what you came to change), then the folder's own order.
  const shown = [
    ...matches.filter((f) => pinnedFirst.has(f.path)),
    ...matches.filter((f) => !pinnedFirst.has(f.path)),
  ].slice(0, 300);

  const move = (e: React.KeyboardEvent, from: number) => {
    const rows = [...(list.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const to = e.key === "ArrowDown" ? from + 1 : e.key === "ArrowUp" ? from - 1 : null;
    if (to === null) return;
    e.preventDefault();
    if (to < 0) list.current?.parentElement?.querySelector<HTMLInputElement>("input")?.focus();
    else rows[Math.min(to, rows.length - 1)]?.focus();
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setPinnedFirst(new Set(project.folderPins ?? []));
          load();
        }
        else setQ("");
      }}
    >
      <PopoverTrigger className={panelAction} title="Pin files from the folder">
        <Pin /> From folder
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-[360px] flex-col">
        <PopoverTitle className="sr-only">Pin files from {project.name}&apos;s folder</PopoverTitle>
        <label className="flex h-10 shrink-0 items-center gap-2 border-b border-foreground/8 px-3">
          <Search className="size-4 shrink-0 text-faint" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && shown[0]) {
                e.preventDefault();
                toggleFolderPin(project.id, shown[0].path);
              } else move(e, -1);
            }}
            placeholder="Find a file to pin"
            aria-label="Find a file to pin"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-faint"
          />
          {listing && <span className="shrink-0 text-xs text-faint">{pins.size} pinned</span>}
        </label>
        {error ? (
          <p role="alert" className="px-3 py-4 text-[13px] text-destructive">
            {error}
          </p>
        ) : !listing ? (
          <p className="px-3 py-4 text-[13px] text-faint">Reading the folder…</p>
        ) : shown.length === 0 ? (
          <p className="px-3 py-4 text-[13px] text-faint">
            {listing.files.length ? `No files match “${q.trim()}”.` : "No files in this folder."}
          </p>
        ) : (
          <ul ref={list} aria-label="Folder files" className="max-h-[min(320px,calc(var(--available-height)-6rem))] overflow-y-auto p-1">
            {shown.map((f, i) => {
              const on = pins.has(f.path);
              const slash = f.path.lastIndexOf("/");
              return (
                <li key={f.path}>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleFolderPin(project.id, f.path)}
                    onKeyDown={(e) => move(e, i)}
                    title={on ? `Unpin ${f.path}` : `Pin ${f.path}`}
                    className="group/row flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] outline-none hover:bg-foreground/5 focus-visible:bg-foreground/6"
                  >
                    <FileText className="size-3.5 shrink-0 text-faint" />
                    <span className="flex min-w-0 flex-1 items-baseline">
                      <span className={cn("truncate", !on && "text-muted-foreground")}>{f.path.slice(slash + 1)}</span>
                      {slash > 0 && <span className="ml-1.5 truncate text-xs text-faint">{f.path.slice(0, slash)}</span>}
                    </span>
                    <span className="shrink-0 text-[11px] text-faint">{size(f.size)}</span>
                    <Pin
                      className={cn(
                        "size-3.5 shrink-0",
                        on ? "fill-current text-foreground" : "text-faint/40 group-hover/row:text-faint group-focus-visible/row:text-faint",
                      )}
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {listing && (
          <p className="shrink-0 border-t border-foreground/8 px-3 py-2 text-[11px] text-faint">
            {listing.total} files
            {listing.ignored ? ` · ${listing.ignored} left out by .gitignore` : ""}
            {matches.length > shown.length ? ` · showing ${shown.length}` : ""} · pinned files go with every chat
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
