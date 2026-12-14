// What a project adds to a send: its instructions (after the global system prompt) and as many of
// its files as fit (src/lib/context.ts).
import { contextLength, estimateTokens, planContext, replyRoom, type ContextPlan, type ContextSource } from "./context";
import { readProjectFiles } from "./project-files";
import type { Message, Project, Settings } from "./types";

/** The project's uploaded files as context sources; their text is read from IndexedDB once. */
function uploadedSources(project: Project): ContextSource[] {
  let texts: Promise<Map<string, string>> | undefined;
  const all = () => (texts ??= readProjectFiles(project.files.filter((f) => f.pinned).map((f) => f.id)));
  return project.files.map((f) => ({
    name: f.name,
    size: f.size,
    pinned: f.pinned,
    load: async () => (await all()).get(f.id) ?? null,
  }));
}

/** The project folder's files (desktop), listed and read live from disk through the app. */
async function folderSources(project: Project): Promise<ContextSource[]> {
  const desktop = typeof window === "undefined" ? undefined : window.chatAppDesktop;
  if (!project.folder || !desktop?.listProjectFiles || !desktop.readProjectFile) return [];
  const listing = await desktop.listProjectFiles(project.id).catch(() => null);
  if (!listing) return [];
  const pins = new Set(project.folderPins ?? []);
  return listing.files.map((f) => ({
    name: f.path,
    size: f.size,
    pinned: pins.has(f.path),
    load: () => desktop.readProjectFile!(project.id, f.path).catch(() => null),
  }));
}

/** Tokens the conversation already takes (text only; pictures aren't counted). */
export function historyTokens(settings: Settings, messages: Pick<Message, "content">[]) {
  return (
    estimateTokens(settings.systemPrompt) +
    messages.reduce((n, m) => n + estimateTokens(m.content) + 4, 0)
  );
}

/** What the project sends with the next message, fitted to the room left in the context. */
export async function projectContext(
  project: Project,
  settings: Settings,
  messages: Pick<Message, "content">[],
): Promise<ContextPlan> {
  const context = contextLength(settings);
  const budget = Math.max(0, context - replyRoom(context) - historyTokens(settings, messages));
  return planContext({
    name: project.name,
    instructions: project.instructions,
    sources: [...uploadedSources(project), ...(await folderSources(project))],
    budget,
  });
}
