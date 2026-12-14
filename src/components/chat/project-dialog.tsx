"use client";
// A project's settings: its name, instructions and files (and, on desktop, its folder).
// Mounted only while open, so each opening starts from the saved project. Files are stored as soon
// as they're added (IndexedDB); the name and instructions on Save.
import { useEffect, useRef, useState } from "react";
import { FileText, Folder, Pin, PinOff, Trash2, Upload } from "lucide-react";
import type { ProjectFolderListing } from "../../../desktop/bridge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ACCEPT } from "@/lib/attachments";
import { addProjectFiles, removeProjectFile, removeProjectFiles } from "@/lib/project-files";
import { actions } from "@/lib/store";
import type { Project } from "@/lib/types";
import { cn } from "@/lib/utils";

export function ProjectDialog({
  project,
  open,
  onOpenChange,
  onCreated,
  onDeleted,
}: {
  /** null: a new project. */
  project: Project | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated?: (project: Project) => void;
  onDeleted?: (id: string) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
        <ProjectForm
          key={project?.id ?? "new"}
          project={project}
          onDone={() => onOpenChange(false)}
          onCreated={onCreated}
          onDeleted={onDeleted}
        />
      </DialogContent>
    </Dialog>
  );
}

function ProjectForm({
  project,
  onDone,
  onCreated,
  onDeleted,
}: {
  project: Project | null;
  onDone: () => void;
  onCreated?: (project: Project) => void;
  onDeleted?: (id: string) => void;
}) {
  const [name, setName] = useState(project?.name ?? "");
  const [instructions, setInstructions] = useState(project?.instructions ?? "");
  const [description, setDescription] = useState(project?.description ?? "");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const save = () => {
    const trimmed = name.trim() || "Untitled project";
    if (project) {
      actions.updateProject(project.id, (p) => ({ ...p, name: trimmed, instructions, description: description.trim() || undefined }));
      onDone();
    } else {
      // The parent keeps the dialog open on the new project, so files can be added next.
      onCreated?.(actions.createProject({ name: trimmed, instructions, description: description.trim() || undefined }));
    }
  };

  return (
    <form
      className="grid gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <DialogHeader>
        <DialogTitle>{project ? "Project" : "New project"}</DialogTitle>
        <DialogDescription>
          Chats in a project share its instructions and files.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor="project-name">Name</Label>
        <Input
          id="project-name"
          autoFocus={!project}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Untitled project"
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="project-description">Description</Label>
        <Input
          id="project-description"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="One line about it, for you"
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="project-instructions">Instructions</Label>
        <Textarea
          id="project-instructions"
          value={instructions}
          onChange={(e) => setInstructions(e.target.value)}
          placeholder="How the model should work in this project: who it's for, what to assume, the style to answer in."
          className="min-h-32"
        />
        <p className="text-xs text-muted-foreground">
          Sent after your system prompt in every chat of this project.
        </p>
      </div>
      {project ? (
        <>
          <ProjectFiles project={project} />
          <ProjectFolder project={project} />
        </>
      ) : (
        <p className="text-xs text-muted-foreground">You can add files once the project is made.</p>
      )}
      <DialogFooter className="items-center sm:justify-between">
        {project ? (
          confirmDelete ? (
            <div className="flex items-center gap-2 text-sm">
              <span className="text-muted-foreground">Its chats stay.</span>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => {
                  void removeProjectFiles(project.id).catch(() => {});
                  void window.chatAppDesktop?.forgetProjectFolder?.(project.id).catch(() => {});
                  actions.deleteProject(project.id);
                  onDeleted?.(project.id);
                  onDone();
                }}
              >
                Delete project
              </Button>
            </div>
          ) : (
            <Button type="button" variant="ghost" size="sm" onClick={() => setConfirmDelete(true)}>
              Delete…
            </Button>
          )
        ) : (
          <span />
        )}
        <Button type="submit">{project ? "Save" : "Create project"}</Button>
      </DialogFooter>
    </form>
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
  const [notice, setNotice] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const add = async (files: File[]) => {
    if (!files.length) return;
    try {
      const { added, refused } = await addProjectFiles(project.id, files);
      if (added.length) actions.updateProject(project.id, (p) => ({ ...p, files: [...p.files, ...added] }));
      setNotice(refused.length ? `Not added: ${refused.join("; ")}.` : null);
    } catch (e) {
      setNotice((e as Error).message);
    }
  };
  const remove = (id: string) => {
    actions.updateProject(project.id, (p) => ({ ...p, files: p.files.filter((f) => f.id !== id) }));
    void removeProjectFile(id).catch(() => {});
  };
  const togglePin = (id: string) =>
    actions.updateProject(project.id, (p) => ({
      ...p,
      files: p.files.map((f) => (f.id === id ? { ...f, pinned: !f.pinned } : f)),
    }));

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
        <Label>Files</Label>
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
                  onClick={() => togglePin(f.id)}
                  aria-label={f.pinned ? `Don't always send ${f.name}` : `Always send ${f.name}`}
                  aria-pressed={f.pinned}
                  title={f.pinned ? "Always sent" : "Listed by name only"}
                  className={iconButton}
                >
                  {f.pinned ? <Pin className="size-3.5" /> : <PinOff className="size-3.5" />}
                </button>
                <button type="button" onClick={() => remove(f.id)} aria-label={`Remove ${f.name}`} className={iconButton}>
                  <Trash2 className="size-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p role={notice ? "alert" : undefined} className={cn("text-xs text-muted-foreground", notice && "text-destructive")}>
        {notice ??
          "Pinned files go with every message, as far as the model's context allows; the rest are listed by name."}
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
      (e) => live && setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "")),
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
      setError((e as Error).message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
    }
  };
  const remove = async () => {
    await desktop.forgetProjectFolder?.(project.id).catch(() => {});
    setListing(null);
    actions.updateProject(project.id, (p) => ({ ...p, folder: undefined, folderPins: undefined }));
  };
  const pins = new Set(project.folderPins ?? []);
  const togglePin = (rel: string) =>
    actions.updateProject(project.id, (p) => {
      const next = new Set(p.folderPins ?? []);
      if (next.has(rel)) next.delete(rel);
      else next.add(rel);
      return { ...p, folderPins: [...next] };
    });
  const q = filter.trim().toLowerCase();
  const files = (listing?.files ?? [])
    .filter((f) => !q || f.path.toLowerCase().includes(q))
    .sort((a, b) => Number(pins.has(b.path)) - Number(pins.has(a.path)))
    .slice(0, 200);

  return (
    <div className="grid gap-2">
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
            <Folder className="size-3.5" /> {folder ? "Change…" : "Choose folder…"}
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
            <Folder className="size-4 shrink-0 text-faint" />
            <span className="min-w-0 flex-1 truncate" title={folder}>
              {folder}
            </span>
            {listing && (
              <span className="shrink-0 text-xs text-faint">
                {listing.files.length}
                {listing.truncated ? "+" : ""} files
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
                    <span className={cn("min-w-0 flex-1 truncate", !pins.has(f.path) && "text-muted-foreground")}>
                      {f.path}
                    </span>
                    <span className="shrink-0 text-xs text-faint">{size(f.size)}</span>
                    <button
                      type="button"
                      onClick={() => togglePin(f.path)}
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
