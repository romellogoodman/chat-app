// What a project adds to a send: its instructions (after the global system prompt) and as many of
// its files as fit (src/lib/context.ts).
import { promptTokens } from "./compact";
import { contextLength, estimateTokens, listRoom, planContext, projectRoom, replyRoom, type ContextPlan, type ContextSource } from "./context";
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

type Sent = Pick<Message, "content"> & { role?: string; attachments?: Message["attachments"] };

/** What the person's new message takes, attached text included (pictures aren't counted). */
function newestTokens(messages: Sent[]) {
  const last = messages.at(-1);
  if (last?.role !== "user") return 0;
  return estimateTokens(last.content + (last.attachments ?? []).map((a) => a.text ?? "").join("")) + 4;
}

/** What the project sends with the next message. It comes from the window, so it stays the same as
 *  the chat grows; only a new message too big to fit beside it takes some of its room. */
export async function projectContext(project: Project, settings: Settings, messages: Sent[]): Promise<ContextPlan> {
  const context = contextLength(settings);
  const prompts = promptTokens(settings);
  const budget = Math.max(
    0,
    Math.min(projectRoom(context, prompts), context - replyRoom(context) - prompts - newestTokens(messages)),
  );
  return planContext({
    name: project.name,
    instructions: project.instructions,
    sources: [...uploadedSources(project), ...(await folderSources(project))],
    budget,
    listBudget: listRoom(context),
  });
}
