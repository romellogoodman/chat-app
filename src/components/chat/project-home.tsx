"use client";
// A project's page (?project=<id>, option A): its mark, name and description, a composer for a new
// chat in it, its chats on the left, and a rail on the right with what every chat gets: its
// instructions, files (pin, add, remove) and, on desktop, its folder.
import { useEffect, useRef, useState } from "react";
import { Bot, ExternalLink, FileText, FolderOpen, GitBranch, MessageSquare, Pencil, Pin, Plus, X } from "lucide-react";
import type { AgentPreflight } from "../../../desktop/bridge";
import { ACCEPT } from "@/lib/attachments";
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
                  {project.folder && (
                    <button type="button" onClick={onEdit} className={panelAction} title="Pin files from the folder">
                      <Pin /> From folder
                    </button>
                  )}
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
                    <button type="button" onClick={() => void window.chatAppDesktop?.openProjectFolder?.(project.id)} className={panelAction}>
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
