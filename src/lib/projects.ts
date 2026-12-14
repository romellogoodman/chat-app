// What a project adds to a send: its instructions, after the global system prompt.
import type { Project } from "./types";

/** The system text a project adds, or "" when it adds nothing. */
export function projectInstructions(project: Project | undefined) {
  const text = project?.instructions.trim();
  if (!project || !text) return "";
  return `Project: ${project.name}\n\n${text}`;
}
