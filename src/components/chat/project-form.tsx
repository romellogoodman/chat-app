"use client";
// New project (?projects=new) and a project's settings (?project=<id>&edit): one page, one column.
// Name, look (icon and color), description and instructions, then where its files come from: a
// folder on this Mac (desktop) or uploaded copies. Uploaded files are stored as soon as they're
// added to an existing project (IndexedDB); for a new one, when it's made. The rest on Save.
import { useEffect, useRef, useState } from "react";
import { Check, FileText, FolderOpen, Pin, PinOff, Trash2, Upload, X } from "lucide-react";
import type { AgentPreflight, ProjectFolderListing } from "../../../desktop/bridge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ACCEPT } from "@/lib/attachments";
import {
  addProjectFiles,
  checkProjectFiles,
  removeProjectFile,
  removeProjectFiles,
  type RefusedFile,
} from "@/lib/project-files";
import { MODE_ABOUT, MODE_LABELS } from "@/lib/agent";
import { PROJECT_COLORS, PROJECT_ICONS, initials } from "@/lib/project-theme";
import { actions, uid } from "@/lib/store";
import type { ApprovalMode, Project } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ProjectMark } from "./project-mark";

const desktopError = (e: unknown) => (e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

// ── File actions, shared with the project page's rail ───────────────────────────────────────────

/** Stores uploaded files for a project and lists them on it. Returns the ones it couldn't take. */
export async function addFilesTo(projectId: string, files: File[]): Promise<RefusedFile[]> {
  if (!files.length) return [];
  try {
    const { added, refused } = await addProjectFiles(projectId, files);
    if (added.length) actions.updateProject(projectId, (p) => ({ ...p, files: [...p.files, ...added] }));
    return refused;
  } catch (e) {
    // The browser's file storage wouldn't open: none went in.
    const reason = `couldn't be stored (${(e as Error).message})`;
    return files.map((f) => ({ name: f.name || "A file", reason }));
  }
}

/** Files a project didn't take, each with why, until dismissed. */
export function RefusedFiles({
  refused,
  onDismiss,
  className,
}: {
  refused: RefusedFile[];
  onDismiss?: () => void;
  className?: string;
}) {
  if (!refused.length) return null;
  const n = refused.length;
  return (
    <div
      role="alert"
      className={cn("rounded-lg bg-destructive/6 px-3 py-2 text-xs text-destructive shadow-[inset_0_0_0_1px] shadow-destructive/15", className)}
    >
      <div className="flex items-start gap-2">
        <p className="flex-1 font-medium">
          {n === 1 ? "1 file wasn't added" : `${n} files weren't added`}. Project files are text or code, up to 2 MB each.
        </p>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss"
            className="-mt-0.5 -mr-1.5 flex size-5 shrink-0 items-center justify-center rounded text-destructive/70 outline-none hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <X className="size-3" />
          </button>
        )}
      </div>
      <ul className="mt-1 grid gap-0.5">
        {refused.map((f, i) => (
          <li key={`${f.name}-${i}`} className="flex min-w-0 gap-1.5">
            <span className="min-w-0 truncate font-medium" title={f.name}>
              {f.name}
            </span>
            <span className="shrink-0 text-destructive/80">— {f.reason}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
export function removeFileFrom(projectId: string, fileId: string) {
  actions.updateProject(projectId, (p) => ({ ...p, files: p.files.filter((f) => f.id !== fileId) }));
  void removeProjectFile(fileId).catch(() => {});
}
export function toggleFilePin(projectId: string, fileId: string) {
  actions.updateProject(projectId, (p) => ({
    ...p,
    files: p.files.map((f) => (f.id === fileId ? { ...f, pinned: !f.pinned } : f)),
  }));
}
export function toggleFolderPin(projectId: string, rel: string) {
  actions.updateProject(projectId, (p) => {
    const next = new Set(p.folderPins ?? []);
    if (next.has(rel)) next.delete(rel);
    else next.add(rel);
    return { ...p, folderPins: [...next] };
  });
}

// ── The page ────────────────────────────────────────────────────────────────────────────────────

const fieldLabel = "flex items-baseline gap-2";
const meta = "text-xs font-normal text-faint";

export function ProjectForm({
  project,
  onDone,
  onCancel,
  onDeleted,
}: {
  /** null: a new project. */
  project: Project | null;
  /** Saved or made: the project's page opens, listing any uploads it couldn't take. */
  onDone: (id: string, refused?: RefusedFile[]) => void;
  onCancel: () => void;
  onDeleted: (id: string) => void;
}) {
  const [name, setName] = useState(project?.name ?? "");
  const [instructions, setInstructions] = useState(project?.instructions ?? "");
  const [description, setDescription] = useState(project?.description ?? "");
  const [icon, setIcon] = useState(project?.icon);
  const [color, setColor] = useState(project?.color);
  const [lookOpen, setLookOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // A new project: its id is made now, so a folder can be picked for it before it's saved.
  const [newId] = useState(() => project?.id ?? uid());
  const [folder, setFolder] = useState<string | null>(null);
  const [folderInfo, setFolderInfo] = useState<AgentPreflight["git"] | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);
  // New project: where its files come from, and uploads waiting for it to be made.
  const [source, setSource] = useState<"folder" | "upload" | null>(null);
  const [pending, setPending] = useState<File[]>([]);
  // Picked files it can't take (too big, not text), named with why; they aren't in `pending`.
  const [refused, setRefused] = useState<RefusedFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<ApprovalMode>(project?.approvalMode ?? "ask");
  const upload = useRef<HTMLInputElement>(null);
  const desktop = typeof window === "undefined" ? undefined : window.chatAppDesktop;
  const canFolder = Boolean(desktop?.pickProjectFolder);

  const pickFolder = async () => {
    try {
      const picked = await desktop?.pickProjectFolder?.(newId);
      if (!picked) return;
      setFolder(picked);
      setSource("folder");
      setFolderError(null);
      if (!name.trim()) setName(picked.split("/").pop() ?? "");
      const pre = await desktop?.agentPreflight?.(newId, { baseUrl: "", model: "" }).catch(() => null);
      setFolderInfo(pre?.git ?? null);
    } catch (e) {
      setFolderError(desktopError(e));
    }
  };

  const save = async () => {
    const trimmed = name.trim() || "Untitled project";
    const look = { icon: icon || undefined, color: color || undefined };
    if (project) {
      actions.updateProject(project.id, (p) => ({
        ...p,
        ...look,
        name: trimmed,
        instructions,
        description: description.trim() || undefined,
      }));
      onDone(project.id);
      return;
    }
    const useFolder = source === "folder" && folder;
    const created = actions.createProject({
      id: newId,
      name: trimmed,
      instructions,
      description: description.trim() || undefined,
      ...look,
      ...(useFolder && { folder, folderPins: [] }),
      ...(desktop?.startAgent && { approvalMode: mode }),
    });
    // A folder picked and then given up for uploads: the app forgets it.
    if (folder && !useFolder) void desktop?.forgetProjectFolder?.(newId).catch(() => {});
    // Files it couldn't take are named again on the project's page.
    let left = source === "upload" ? refused : [];
    if (source === "upload" && pending.length) {
      setBusy(true);
      left = [...left, ...(await addFilesTo(created.id, pending))];
      setBusy(false);
    }
    onDone(created.id, left);
  };

  const remove = () => {
    if (!project) return;
    void removeProjectFiles(project.id).catch(() => {});
    void window.chatAppDesktop?.forgetProjectFolder?.(project.id).catch(() => {});
    actions.deleteProject(project.id);
    onDeleted(project.id);
  };

  const sourceCard = (on: boolean) =>
    cn(
      "flex min-w-0 flex-1 items-start gap-3 rounded-xl border bg-background px-3.5 py-3 text-left outline-none transition-colors hover:border-foreground/25 focus-visible:ring-2 focus-visible:ring-ring/50",
      on ? "border-foreground/80 ring-1 ring-foreground/80" : "border-foreground/12",
    );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <form
        className="mx-auto grid w-full max-w-[600px] gap-5 px-6 pt-4 pb-16"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div>
          <h1 className="text-[26px] font-semibold tracking-tight">{project ? "Edit project" : "New project"}</h1>
          <p className="mt-1.5 text-[15px] text-muted-foreground">
            Every chat started in a project gets its instructions and pinned files.
          </p>
        </div>

        <div className="grid gap-2">
          <Label htmlFor="project-name">Name</Label>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setLookOpen((o) => !o)}
              aria-expanded={lookOpen}
              aria-controls="project-look"
              aria-label="Icon and color"
              title="Icon and color"
              className="rounded-[11px] outline-none ring-offset-2 ring-offset-background hover:ring-2 hover:ring-foreground/15 focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <ProjectMark project={{ name: name || "?", icon, color }} size="lg" />
            </button>
            <Input
              id="project-name"
              autoFocus={!project}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Untitled project"
              className="h-10 text-[15px] md:text-[15px]"
            />
          </div>
          {lookOpen && (
            <LookPicker id="project-look" name={name} icon={icon} color={color} onIcon={setIcon} onColor={setColor} />
          )}
        </div>

        <div className="grid gap-2">
          <Label htmlFor="project-description" className={fieldLabel}>
            Description <span className={meta}>optional</span>
          </Label>
          <Input
            id="project-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="One line about it, for you"
            className="h-10"
          />
        </div>

        <div className="grid gap-2">
          <Label htmlFor="project-instructions" className={fieldLabel}>
            Instructions <span className={meta}>added after your system prompt</span>
          </Label>
          <Textarea
            id="project-instructions"
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
            placeholder="How the model should work in this project: who it's for, what to assume, the style to answer in."
            className="min-h-28"
          />
        </div>

        {project ? (
          <>
            <ProjectFiles project={project} />
            <ProjectFolder project={project} />
          </>
        ) : (
          <div className="grid gap-2">
            <Label className={fieldLabel}>
              Files <span className={meta}>pin the ones every chat needs after it&apos;s made</span>
            </Label>
            <div className="flex flex-col gap-2.5 sm:flex-row">
              {canFolder && (
                <button
                  type="button"
                  aria-pressed={source === "folder"}
                  onClick={() => (folder ? setSource(source === "folder" ? null : "folder") : void pickFolder())}
                  className={sourceCard(source === "folder")}
                >
                  <FolderOpen className="mt-0.5 size-[18px] shrink-0 text-muted-foreground" />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">Link a folder</span>
                    {folder ? (
                      <>
                        <span className="block truncate font-mono text-xs text-muted-foreground">
                          {folder.replace(/^\/Users\/[^/]+/, "~")}
                        </span>
                        {folderInfo && (
                          <span className="block truncate text-xs text-faint">
                            {folderInfo.repo
                              ? `git · ${folderInfo.branch ?? "detached"} · ${folderInfo.files} files`
                              : "Not a git repository: agent changes can't be undone"}
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="block text-xs text-faint">Read live from disk. Agents can work in it.</span>
                    )}
                  </span>
                </button>
              )}
              <button
                type="button"
                aria-pressed={source === "upload"}
                onClick={() => {
                  setSource("upload");
                  upload.current?.click();
                }}
                className={sourceCard(source === "upload")}
              >
                <Upload className="mt-0.5 size-[18px] shrink-0 text-muted-foreground" />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">Upload files</span>
                  <span className="block text-xs text-faint">
                    {pending.length
                      ? `${pending.length} ${pending.length === 1 ? "file" : "files"} to add`
                      : `Copies kept ${canFolder ? "in the app" : "in this browser"}. Text, code, CSV.`}
                  </span>
                </span>
              </button>
              <input
                ref={upload}
                type="file"
                multiple
                accept={ACCEPT}
                className="hidden"
                data-testid="new-project-file-input"
                onChange={async (e) => {
                  const files = [...(e.target.files ?? [])];
                  e.target.value = "";
                  if (!files.length) {
                    if (!pending.length) setSource(folder ? "folder" : null);
                    return;
                  }
                  // Checked now, so what can't go in is named before the project is made.
                  const { ok, refused: no } = await checkProjectFiles(files);
                  setSource("upload");
                  setPending((p) => [...p, ...ok]);
                  setRefused(no);
                }}
              />
            </div>
            {canFolder && folder && source === "folder" && (
              <button
                type="button"
                onClick={() => void pickFolder()}
                className="justify-self-start text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                Choose a different folder…
              </button>
            )}
            {source === "upload" && pending.length > 0 && (
              <ul className="flex flex-wrap gap-1.5">
                {pending.map((f, i) => (
                  <li key={`${f.name}-${i}`} className="flex h-7 items-center gap-1.5 rounded-lg bg-foreground/5 pr-1 pl-2.5 text-[13px]">
                    <FileText className="size-3.5 text-faint" />
                    <span className="max-w-48 truncate">{f.name}</span>
                    <button
                      type="button"
                      aria-label={`Don't add ${f.name}`}
                      onClick={() => setPending((p) => p.filter((_, j) => j !== i))}
                      className="flex size-5 items-center justify-center rounded text-faint hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {source === "upload" && <RefusedFiles refused={refused} onDismiss={() => setRefused([])} />}
            {folderError && <p className="text-xs text-destructive">{folderError}</p>}
          </div>
        )}

        {desktop?.startAgent && (project?.folder || (source === "folder" && folder)) && (
          <div className="grid gap-2">
            <Label id="agent-mode-label">Agent chats</Label>
            <div role="radiogroup" aria-labelledby="agent-mode-label" className="flex flex-wrap gap-1.5">
              {(Object.keys(MODE_LABELS) as ApprovalMode[]).map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={mode === m}
                  onClick={() => {
                    setMode(m);
                    if (project) actions.updateProject(project.id, (p) => ({ ...p, approvalMode: m }));
                  }}
                  className={cn("rounded-lg border px-3 py-1 text-sm hover:bg-foreground/5", mode === m && "border-foreground/30 bg-foreground/6")}
                >
                  {MODE_LABELS[m]}
                </button>
              ))}
            </div>
            <p className="text-xs text-muted-foreground">{MODE_ABOUT[mode]}.</p>
          </div>
        )}

        <div className="mt-1 flex items-center gap-2">
          <p className="flex-1 text-xs text-faint">
            {project ? "" : canFolder ? "Agent chats can run in a linked folder." : "Folders and agent chats are in the Mac app."}
          </p>
          <Button type="button" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" disabled={busy} className="rounded-full px-4">
            {project ? "Save" : busy ? "Adding files…" : "Create project"}
          </Button>
        </div>

        {project && (
          <div className="mt-6 flex items-center justify-between gap-4 border-t border-foreground/8 pt-5">
            <div>
              <p className="text-sm font-medium">Delete project</p>
              <p className="text-xs text-muted-foreground">Its chats stay, as chats outside any project.</p>
            </div>
            {confirmDelete ? (
              <div className="flex items-center gap-1.5">
                <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
                  Keep it
                </Button>
                <Button type="button" variant="destructive" size="sm" onClick={remove}>
                  Delete {project.name}
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirmDelete(true)}
              >
                Delete…
              </Button>
            )}
          </div>
        )}
      </form>
    </div>
  );
}

/** Color swatches (or none), then icons (or the initials). */
function LookPicker({
  id,
  name,
  icon,
  color,
  onIcon,
  onColor,
}: {
  id: string;
  name: string;
  icon?: string;
  color?: string;
  onIcon: (id: string | undefined) => void;
  onColor: (id: string | undefined) => void;
}) {
  const choice =
    "flex size-8 items-center justify-center rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring/60";
  return (
    <div id={id} className="grid gap-3 rounded-xl bg-well p-3.5 shadow-[inset_0_0_0_1px_var(--well-line)]">
      <div role="radiogroup" aria-label="Color" className="flex flex-wrap gap-1">
        <button
          type="button"
          role="radio"
          aria-checked={!color}
          aria-label="No color"
          title="No color"
          onClick={() => onColor(undefined)}
          className={cn(choice, "aria-checked:ring-2 aria-checked:ring-foreground/60")}
        >
          <span className="size-5 rounded-full border border-foreground/20 bg-[linear-gradient(135deg,transparent_45%,var(--faint)_45%,var(--faint)_55%,transparent_55%)]" />
        </button>
        {PROJECT_COLORS.map((c) => (
          <button
            key={c.id}
            type="button"
            role="radio"
            aria-checked={color === c.id}
            aria-label={c.name}
            title={c.name}
            onClick={() => onColor(c.id)}
            className={cn(choice, "aria-checked:ring-2 aria-checked:ring-foreground/60")}
          >
            <span className="flex size-5 items-center justify-center rounded-full" style={{ background: c.swatch }}>
              {color === c.id && <Check className="size-3 text-white" strokeWidth={3} />}
            </span>
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label="Icon" className="flex flex-wrap gap-1">
        <button
          type="button"
          role="radio"
          aria-checked={!icon}
          aria-label="Initials"
          title="Initials"
          onClick={() => onIcon(undefined)}
          className={cn(choice, "text-xs font-semibold text-muted-foreground hover:bg-foreground/6 aria-checked:bg-foreground/10 aria-checked:text-foreground")}
        >
          {initials(name || "?")}
        </button>
        {PROJECT_ICONS.map(({ id: iconId, name: label, Icon }) => (
          <button
            key={iconId}
            type="button"
            role="radio"
            aria-checked={icon === iconId}
            aria-label={label}
            title={label}
            onClick={() => onIcon(iconId)}
            className={cn(choice, "text-muted-foreground hover:bg-foreground/6 aria-checked:bg-foreground/10 aria-checked:text-foreground")}
          >
            <Icon className="size-4" />
          </button>
        ))}
      </div>
    </div>
  );
}

function size(bytes: number) {
  return bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${Math.round(bytes / 1024)} KB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const iconButton =
  "flex size-7 shrink-0 items-center justify-center rounded-md text-faint outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50";

/** Uploaded copies of text and code files. Pinned ones always go with a send (as far as they fit);
 *  the rest are listed by name, so the model knows they exist. */
function ProjectFiles({ project }: { project: Project }) {
  const input = useRef<HTMLInputElement>(null);
  const [refused, setRefused] = useState<RefusedFile[]>([]);
  const [dragging, setDragging] = useState(false);
  const add = async (files: File[]) => setRefused(await addFilesTo(project.id, files));

  return (
    <div
      className="grid gap-2"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        void add([...e.dataTransfer.files]);
      }}
    >
      <div className="flex items-center justify-between">
        <Label className={fieldLabel}>
          Files <span className={meta}>uploaded copies</span>
        </Label>
        <button
          type="button"
          onClick={() => input.current?.click()}
          className="flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-foreground/6 hover:text-foreground"
        >
          <Upload className="size-3.5" /> Add files
        </button>
        <input
          ref={input}
          type="file"
          multiple
          accept={ACCEPT}
          className="hidden"
          data-testid="project-file-input"
          onChange={(e) => {
            void add([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
      </div>
      <div className={cn("rounded-lg border p-1", dragging && "border-dashed border-foreground/30 bg-foreground/3")}>
        {project.files.length === 0 ? (
          <p className="px-2.5 py-3 text-center text-sm text-muted-foreground">Drop text or code files here.</p>
        ) : (
          <ul className="max-h-56 overflow-y-auto">
            {project.files.map((f) => (
              <li key={f.id} className="flex items-center gap-2 rounded-md py-1 pr-1 pl-2.5 text-sm hover:bg-foreground/4">
                <FileText className="size-4 shrink-0 text-faint" />
                <span className={cn("min-w-0 flex-1 truncate", !f.pinned && "text-muted-foreground")}>{f.name}</span>
                <span className="shrink-0 text-xs text-faint">{size(f.size)}</span>
                <button
                  type="button"
                  onClick={() => toggleFilePin(project.id, f.id)}
                  aria-label={f.pinned ? `Don't always send ${f.name}` : `Always send ${f.name}`}
                  aria-pressed={f.pinned}
                  title={f.pinned ? "Always sent" : "Listed by name only"}
                  className={iconButton}
                >
                  {f.pinned ? <Pin className="size-3.5" /> : <PinOff className="size-3.5" />}
                </button>
                <button type="button" onClick={() => removeFileFrom(project.id, f.id)} aria-label={`Remove ${f.name}`} className={iconButton}>
                  <Trash2 className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <RefusedFiles refused={refused} onDismiss={() => setRefused([])} />
      <p className="text-xs text-muted-foreground">
        Pinned files go with every message, as far as the model&apos;s context allows; the rest are listed by name.
      </p>
    </div>
  );
}

/** Desktop only: a folder on disk whose files are read live at send time; agent chats run in it. */
function ProjectFolder({ project }: { project: Project }) {
  const desktop = typeof window === "undefined" ? undefined : window.chatAppDesktop;
  const [listing, setListing] = useState<ProjectFolderListing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");

  const folder = project.folder;
  useEffect(() => {
    if (!folder || !desktop?.listProjectFiles) return;
    let live = true;
    desktop.listProjectFiles(project.id).then(
      (l) => {
        if (!live) return;
        setListing(l);
        setError(null);
      },
      (e) => live && setError(desktopError(e)),
    );
    return () => {
      live = false;
    };
  }, [folder, project.id, desktop]);

  if (!desktop?.pickProjectFolder) return null;

  const choose = async () => {
    try {
      const picked = await desktop.pickProjectFolder!(project.id);
      if (picked) actions.updateProject(project.id, (p) => ({ ...p, folder: picked, folderPins: [] }));
    } catch (e) {
      setError(desktopError(e));
    }
  };
  const remove = async () => {
    await desktop.forgetProjectFolder?.(project.id).catch(() => {});
    setListing(null);
    actions.updateProject(project.id, (p) => ({ ...p, folder: undefined, folderPins: undefined }));
  };
  const pins = new Set(project.folderPins ?? []);
  const q = filter.trim().toLowerCase();
  const files = (listing?.files ?? [])
    .filter((f) => !q || f.path.toLowerCase().includes(q))
    .sort((a, b) => Number(pins.has(b.path)) - Number(pins.has(a.path)))
    .slice(0, 200);

  return (
    <div className="grid gap-2" id="project-folder">
      <div className="flex items-center justify-between">
        <Label>Folder</Label>
        <div className="flex items-center gap-1">
          {folder && (
            <button
              type="button"
              onClick={() => void desktop.openProjectFolder?.(project.id)}
              className="rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-foreground/6 hover:text-foreground"
            >
              Show in Finder
            </button>
          )}
          <button
            type="button"
            onClick={() => void choose()}
            className="flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-foreground/6 hover:text-foreground"
          >
            <FolderOpen className="size-3.5" /> {folder ? "Change…" : "Choose folder…"}
          </button>
          {folder && (
            <button
              type="button"
              onClick={() => void remove()}
              className="rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-foreground/6 hover:text-foreground"
            >
              Remove
            </button>
          )}
        </div>
      </div>
      {folder ? (
        <div className="rounded-lg border p-1">
          <div className="flex items-center gap-2 px-2.5 py-1.5 text-sm">
            <FolderOpen className="size-4 shrink-0 text-faint" />
            <span className="min-w-0 flex-1 truncate" title={folder}>
              {folder}
            </span>
            {listing && (
              <span className="shrink-0 text-xs text-faint">
                {listing.total} files{listing.ignored ? `, ${listing.ignored} ignored` : ""}
              </span>
            )}
          </div>
          {listing && listing.files.length > 0 && (
            <>
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Find a file to pin"
                aria-label="Find a file to pin"
                className="mx-1 mb-1 h-8 w-[calc(100%-0.5rem)] rounded-md bg-foreground/4 px-2.5 text-sm outline-none placeholder:text-faint focus-visible:ring-2 focus-visible:ring-ring/50"
              />
              <ul className="max-h-48 overflow-y-auto">
                {files.map((f) => (
                  <li key={f.path} className="flex items-center gap-2 rounded-md py-0.5 pr-1 pl-2.5 text-sm hover:bg-foreground/4">
                    <span className={cn("min-w-0 flex-1 truncate", !pins.has(f.path) && "text-muted-foreground")}>{f.path}</span>
                    <span className="shrink-0 text-xs text-faint">{size(f.size)}</span>
                    <button
                      type="button"
                      onClick={() => toggleFolderPin(project.id, f.path)}
                      aria-label={pins.has(f.path) ? `Don't always send ${f.path}` : `Always send ${f.path}`}
                      aria-pressed={pins.has(f.path)}
                      className={iconButton}
                    >
                      {pins.has(f.path) ? <Pin className="size-3.5" /> : <PinOff className="size-3.5" />}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      ) : null}
      <p role={error ? "alert" : undefined} className={cn("text-xs text-muted-foreground", error && "text-destructive")}>
        {error ??
          (folder
            ? "Read fresh from disk with each message: pinned files go in, the rest are listed by name. Agent chats work in this folder."
            : "Link a folder on this Mac to send its files and to run a coding agent in it.")}
      </p>
    </div>
  );
}
