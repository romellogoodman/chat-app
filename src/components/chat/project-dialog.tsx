"use client";
// A project's settings: its name and instructions (later: its files and, on desktop, its folder).
// Mounted only while open, so each opening starts from the saved project.
import { useState } from "react";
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
import { actions } from "@/lib/store";
import type { Project } from "@/lib/types";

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
  const [confirmDelete, setConfirmDelete] = useState(false);

  const save = () => {
    const trimmed = name.trim() || "Untitled project";
    if (project) {
      actions.updateProject(project.id, (p) => ({ ...p, name: trimmed, instructions }));
    } else {
      onCreated?.(actions.createProject({ name: trimmed, instructions }));
    }
    onDone();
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
