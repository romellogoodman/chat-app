// Chats as a file you can carry: the same Chat shape the store keeps, in a versioned envelope.
// One file moves chats between the website, the desktop app, another computer or a backup; a full
// export also carries the projects (optional, so older files and older apps still work). A full
// export is a .zip holding this file as chats.json, its pictures beside it (src/lib/chats-zip.ts).
// No settings and never an API key: a file is something people send each other.
import { z } from "zod";
import { agentFromFile, interruptRun } from "./agent-runs";
import { historyText } from "./gen-ui/parts";
import { importChatGPT, isChatGPTExport } from "./importers/chatgpt";
import { importClaude, isClaudeExport } from "./importers/claude";
import type { Chat, Project, ProjectFile } from "./types";

export const FORMAT = "chat-app.chats";
export const VERSION = 1;

export type ChatsFile = {
  format: typeof FORMAT;
  version: number;
  /** ISO time the file was made. */
  exportedAt: string;
  chats: Chat[];
  /** Optional, so files without it still import (and apps without projects ignore it). */
  projects?: PortableProject[];
};

/** A project as it travels: the record, with each uploaded file's text when the export had room
 *  for it (src/lib/files.ts). A folder is its path only; its files stay on that Mac. */
export type PortableProject = Omit<Project, "files"> & { files: (ProjectFile & { text?: string })[] };

const attachment = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.enum(["image", "text", "folder"]),
  mime: z.string(),
  size: z.number(),
  // Pictures are shown with <img src>, so only data URLs, never a link out.
  dataUrl: z.string().startsWith("data:").optional(),
  text: z.string().optional(),
  truncated: z.boolean().optional(),
  path: z.string().optional(),
});

// AI SDK UIMessage parts (text and tool parts) have many shapes and grow with the SDK: check the
// tag and keep the rest as it is.
const part = z.looseObject({ type: z.string() });

/** What a message says: also what each other version of a retried reply holds. */
const said = z.object({
  content: z.string(),
  error: z.string().optional(),
  reasoning: z.string().optional(),
  reasoningMs: z.number().optional(),
  model: z.string().optional(),
  attachments: z.array(attachment).optional(),
  parts: z.array(part).optional(),
  widgetState: z.record(z.string(), z.unknown()).optional(),
  steps: z.array(part).optional(),
  run: z.looseObject({ startedAt: z.number() }).optional(),
  createdAt: z.number(),
});

const message = said.extend({
  id: z.string(),
  role: z.enum(["system", "user", "assistant"]),
  versions: z.array(said).optional(),
  version: z.number().int().nonnegative().optional(),
});

const chat = z.object({
  id: z.string().min(1).max(200),
  title: z.string(),
  messages: z.array(message),
  createdAt: z.number(),
  updatedAt: z.number(),
  projectId: z.string().optional(),
  pinnedAt: z.number().optional(),
  unread: z.boolean().optional(),
  agent: z.looseObject({ mode: z.enum(["ask", "edits", "all"]) }).optional(),
  source: z.enum(["chatgpt", "claude"]).optional(),
  summary: z.object({ text: z.string(), upTo: z.string(), at: z.number() }).optional(),
});

const project = z.object({
  id: z.string().min(1).max(200),
  name: z.string(),
  instructions: z.string(),
  files: z.array(
    z.object({
      id: z.string().min(1).max(200),
      name: z.string(),
      size: z.number(),
      pinned: z.boolean(),
      addedAt: z.number(),
      text: z.string().optional(),
    }),
  ),
  folder: z.string().optional(),
  folderPins: z.array(z.string()).optional(),
  description: z.string().optional(),
  icon: z.string().optional(),
  color: z.string().optional(),
  approvalMode: z.enum(["ask", "edits", "all"]).optional(),
  pinnedAt: z.number().optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
});

const envelope = z.object({
  format: z.literal(FORMAT),
  version: z.number().int().positive(),
  exportedAt: z.string().optional(),
  chats: z.array(z.unknown()),
  projects: z.array(z.unknown()).optional(),
});

export function toChatsFile(chats: Chat[], now = new Date(), projects?: PortableProject[]): string {
  const file: ChatsFile = {
    format: FORMAT,
    version: VERSION,
    exportedAt: now.toISOString(),
    chats,
    ...(projects?.length && { projects }),
  };
  return JSON.stringify(file, null, 2);
}

export type ParsedChats = {
  chats: Chat[];
  /** Projects in the file (none in files from before projects travelled). */
  projects: PortableProject[];
  /** Chats in the file that didn't pass the check, with why (the rest still import). */
  damaged: { title: string; reason: string }[];
};

export type ParsedImport = ParsedChats & {
  /** Whose file it was: this app's own, or another app's data export. */
  source: "Chat" | "ChatGPT" | "Claude";
  messages: number;
  /** Other apps' exports: conversations with no text (left out), and pictures, files and tool
   *  output left out of the rest. */
  empty: number;
  skippedParts: number;
};

/** Reads any file Import takes: a chats file, or conversations.json from a ChatGPT or Claude data
 *  export. Throws an Error with a sentence a person can act on when it's none of them. */
export function parseImport(text: string): ParsedImport {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("Chat can't read this file: it isn't a chats export, or it is damaged or cut short.");
  }
  return parseImportData(data);
}

/** parseImport for a file already parsed (chats.json from this app's .zip, src/lib/chats-zip.ts). */
export function parseImportData(data: unknown): ParsedImport {
  if (isChatGPTExport(data)) return { ...importChatGPT(data), projects: [] };
  if (isClaudeExport(data)) return { ...importClaude(data), projects: [] };
  const own = parseChatsData(data);
  const messages = own.chats.reduce((n, c) => n + c.messages.length, 0);
  return { ...own, source: "Chat", messages, empty: 0, skippedParts: 0 };
}

function parseChatsData(data: unknown): ParsedChats {
  const head = envelope.safeParse(data);
  if (!head.success) {
    const format = (data as { format?: unknown } | null)?.format;
    throw new Error(
      format === FORMAT
        ? `This chats export is damaged: ${describe(head.error, "envelope")}.`
        : "This file isn't a chats export from Chat, or conversations.json from a ChatGPT or Claude export.",
    );
  }
  if (head.data.version > VERSION)
    throw new Error("This file was made by a newer version of Chat. Update the app, then import it again.");

  const chats: Chat[] = [];
  const damaged: ParsedChats["damaged"] = [];
  head.data.chats.forEach((raw, i) => {
    const parsed = chat.safeParse(raw);
    if (parsed.success) chats.push(fromFile(parsed.data as unknown as Chat));
    else {
      const title = (raw as { title?: unknown } | null)?.title;
      damaged.push({
        title: typeof title === "string" && title ? title : `Chat ${i + 1}`,
        reason: describe(parsed.error, "chat"),
      });
    }
  });
  const projects: PortableProject[] = [];
  (head.data.projects ?? []).forEach((raw, i) => {
    const parsed = project.safeParse(raw);
    if (parsed.success) projects.push(parsed.data);
    else {
      const name = (raw as { name?: unknown } | null)?.name;
      damaged.push({ title: `Project ${typeof name === "string" && name ? name : i + 1}`, reason: describe(parsed.error, "project") });
    }
  });
  return { chats, projects, damaged };
}

/** Agent chats arrive settled and without the sender's permissions (src/lib/agent-runs.ts). */
function fromFile(c: Chat): Chat {
  if (!c.agent && !c.messages.some((m) => m.steps || m.run)) return c;
  return { ...c, ...(c.agent && { agent: agentFromFile(c.agent) }), messages: c.messages.map(interruptRun) };
}

/** What a field is called in a sentence. */
const FIELD_WORDS: Record<string, string> = {
  id: "id",
  title: "title",
  name: "name",
  role: "sender",
  content: "text",
  createdAt: "date",
  updatedAt: "date",
  addedAt: "date",
  instructions: "instructions",
  size: "size",
  version: "version number",
  chats: "list of chats",
  projects: "list of projects",
  messages: "list of messages",
  files: "list of files",
  attachments: "attachments",
};

/** Words that take no "a" or "an" ("has instructions Chat can't read"). */
const PLURAL_WORDS = new Set(["instructions", "attachments"]);

/** The first thing wrong with a chat, a project or the file itself, in plain words: which message
 *  or file, and what about it. Never the field path ("messages.0.role"). */
function describe(error: z.ZodError, what: "chat" | "project" | "envelope") {
  const issue = error.issues[0];
  const [first, index, inner] = issue.path;
  const missing = /received undefined/.test(issue.message);
  const say = (owner: string, field: PropertyKey | undefined) => {
    const word = typeof field === "string" ? FIELD_WORDS[field] : undefined;
    if (!word) return `${owner} has a part Chat can't read`;
    const article = PLURAL_WORDS.has(word) ? "" : /^[aeiou]/.test(word) ? "an " : "a ";
    return missing ? `${owner} has no ${word}` : `${owner} has ${article}${word} Chat can't read`;
  };
  if (what === "envelope") return issue.path.length ? say("the file", first) : "it isn't in the form Chat writes";
  if (!issue.path.length) return `it isn't a ${what}`;
  if (typeof index === "number" && first === "messages") return say(`message ${index + 1}`, inner);
  if (typeof index === "number" && first === "files") return say(`file ${index + 1}`, inner);
  return say("it", first);
}

/** One chat as Markdown to read outside the app or paste into notes. Widgets are written as the
 *  ```ui fences the app reads back; pictures are named, not embedded. */
export function chatToMarkdown(c: Chat): string {
  const out = [`# ${c.title}`];
  for (const m of c.messages) {
    if (m.role === "system") continue;
    out.push(m.role === "user" ? "## You" : `## ${m.model || "Assistant"}`);
    if (m.reasoning?.trim()) {
      const secs = m.reasoningMs ? ` for ${Math.max(1, Math.round(m.reasoningMs / 1000))}s` : "";
      out.push(`<details><summary>Thought${secs}</summary>\n\n${m.reasoning.trim()}\n\n</details>`);
    }
    const text = historyText(m, m.content).trim();
    if (text) out.push(text);
    if (m.attachments?.length) {
      const kinds = { image: "picture", text: "file", folder: "folder" } as const;
      out.push(`_Attached: ${m.attachments.map((a) => `${a.name} (${kinds[a.kind]})`).join(", ")}_`);
    }
    if (m.error) out.push(`> Error: ${m.error}`);
  }
  return out.join("\n\n") + "\n";
}
