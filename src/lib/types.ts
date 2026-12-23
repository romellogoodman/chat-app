import type { UIMessage } from "ai";
import { PROMPT_PRESETS } from "./prompts";

export type Role = "system" | "user" | "assistant";

/** A picture, text file or folder sent with a user message (src/lib/attachments.ts has the caps). */
export type Attachment = {
  id: string;
  name: string;
  kind: "image" | "text" | "folder";
  mime: string;
  /** The file's size on disk, in bytes (0 for folders). */
  size: number;
  /** Pictures: the picture itself, shrunk to fit (see IMAGE_EDGE). */
  dataUrl?: string;
  /** Text files: their text. Folders: their top-level names, one per line. */
  text?: string;
  /** A text file cut at TEXT_MAX_CHARS. */
  truncated?: boolean;
  /** Folders in the desktop app: where it is. */
  path?: string;
};

export type Message = {
  id: string;
  role: Role;
  content: string;
  /** Set on assistant messages that ended in an error. */
  error?: string;
  /** Thinking text some models stream separately (reasoning_content). */
  reasoning?: string;
  /** How long the model thought, from its first reasoning token to its answer (or its last
   *  reasoning token). Missing on messages saved before this was recorded. */
  reasoningMs?: number;
  model?: string;
  /** User messages: what was attached. */
  attachments?: Attachment[];
  /** Assistant replies that showed a widget: their text and tool parts in order (AI SDK UIMessage
   *  parts, without reasoning, which stays in `reasoning`). `content` keeps the text alone, for
   *  copying, titles and chats saved before parts. */
  parts?: MessagePart[];
  /** What the reader did inside this reply's widgets (checked steps, picked tab), by widget key. */
  widgetState?: Record<string, unknown>;
  /** Agent chats: the run's steps in order (text, thinking, tools). `content` keeps the text. */
  steps?: AgentStep[];
  /** Agent chats: the run itself. */
  run?: AgentRun;
  createdAt: number;
  /** Retried replies: the other versions, oldest first. The message itself is the one showing
   *  (src/lib/versions.ts). */
  versions?: MessageVersion[];
  /** Where the showing version sits among them all (0 = the first). */
  version?: number;
};

export type MessageVersion = Omit<Message, "id" | "role" | "versions" | "version">;

export type MessagePart = UIMessage["parts"][number];

/** How a gated tool was let through (desktop/bridge.d.ts, AgentAllowed). */
export type AgentAllowed = "once" | "chat" | "auto" | "denied" | "cancelled" | "blocked" | "not-gated";

export type AgentStep =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | {
      type: "tool";
      id: string;
      name: string;
      args?: Record<string, unknown>;
      /** "interrupted": it was going when Chat (or its agent) went away, and never finished. */
      status: "pending" | "running" | "done" | "error" | "interrupted";
      /** Its output (bash), result text, or error. */
      output?: string;
      /** edit: the unified diff. */
      patch?: string;
      exitCode?: number;
      allowed?: AgentAllowed;
      /** An approval card is open for it. */
      approval?: { requestId: string };
      /** ask_user: what the model asked. `requestId` while the person can still answer. */
      question?: { requestId?: string; question: string; options: string[] };
      startedAt?: number;
      ms?: number;
    }
  | { type: "notice"; text: string };

export type AgentRun = {
  startedAt: number;
  ms?: number;
  tools?: number;
  aborted?: boolean;
  /** A git checkpoint taken before the run (null: the folder isn't a git repository). */
  checkpoint?: { sha: string; at: number } | null;
  /** With `checkpoint: null`: the folder is a git repository, but taking the checkpoint failed. */
  checkpointFailed?: boolean;
  /** A second checkpoint taken when the run ended, so its review shows that run alone. */
  end?: { sha: string; at: number };
  /** What changed in the folder during the run (since the checkpoint), once it's done. */
  changes?: { path: string; added: number; removed: number; status: "added" | "modified" | "deleted" }[];
  /** Undone to the checkpoint. */
  undone?: boolean;
  /** Chat (or its agent) went away mid-run; found on the next load. */
  interrupted?: boolean;
};

export type Chat = {
  id: string;
  title: string;
  messages: Message[];
  createdAt: number;
  updatedAt: number;
  /** The project this chat belongs to; its instructions and files go with every send. */
  projectId?: string;
  /** When it was pinned: pinned chats leave their list for the sidebar's Pinned group. */
  pinnedAt?: number;
  /** Agent chats (desktop): pi runs in the project's folder. */
  agent?: AgentChat;
  /** A reply arrived while the person was elsewhere, or they marked it so; the sidebar shows a dot. */
  unread?: boolean;
  /** Incognito: kept only in this window's memory. Never written to storage, and left out of the
   *  sidebar, Search and exports; dropped when the person leaves it (src/lib/store.ts). */
  private?: boolean;
  /** Imported from another app's data export (its id is then "chatgpt-…" / "claude-…"). */
  source?: "chatgpt" | "claude";  /** Plain chats that outgrew the model's context (src/lib/compact.ts). */
  summary?: ChatSummary;
};

/** What the model gets in place of a chat's oldest messages once they no longer fit. The messages
 *  themselves stay in the chat and on screen. */
export type ChatSummary = {
  /** The summary, written by the model the chat was using. */
  text: string;
  /** The id of the last message it covers; the messages after it are sent in full. */
  upTo: string;
  at: number;
};

/** How an agent chat asks before acting (chat-gate in desktop/agent/chat-gate.ts). */
export type ApprovalMode = "ask" | "edits" | "all";

export type AgentChat = {
  mode: ApprovalMode;
  /** pi's own transcript, in the app's agent-sessions folder; resumed on the next start. */
  sessionFile?: string;
  /** "Allow in this chat" answers, kept with the chat so they hold after it's reopened. */
  allowed?: ("edits" | "bash")[];
  /** Shell commands may reach the network (they run sandboxed without it otherwise). */
  network?: boolean;
};

/** A project file: its text lives in IndexedDB (src/lib/project-files.ts), this is the record. */
export type ProjectFile = {
  id: string;
  name: string;
  size: number;
  /** Always sent with the project's chats (as far as the context budget allows). */
  pinned: boolean;
  addedAt: number;
};

/** Instructions and files shared by a group of chats; on desktop, optionally a folder on disk. */
export type Project = {
  id: string;
  name: string;
  /** Sent after the global system prompt in every chat of the project. */
  instructions: string;
  files: ProjectFile[];
  /** Desktop: the folder's path, for display. The app's own allow-list (in the main process) is
   *  what decides whether the page may read it. */
  folder?: string;
  /** Folder files (paths relative to the folder) always sent, read fresh from disk at send time. */
  folderPins?: string[];
  /** One line under the name on the project's home. */
  description?: string;
  /** Its mark: a PROJECT_ICONS id (src/lib/project-theme.ts); missing, its initials. */
  icon?: string;
  /** A PROJECT_COLORS id; missing, a plain grey mark. */
  color?: string;
  /** The approval mode new agent chats in this project start with (default "ask"). */
  approvalMode?: ApprovalMode;
  /** New agent chats in this project start with network on for shell commands. */
  agentNetwork?: boolean;
  pinnedAt?: number;
  createdAt: number;
  updatedAt: number;
};

/** "server": requests go through this app's /api routes (no CORS needed; desktop and local runs).
 *  "browser": the page calls the model server directly (the hosted site, which can't reach your machine). */
export type Connection = "auto" | "server" | "browser";

/** Which kind of server the app talks to. Local ones, OpenAI and OpenRouter (one key, many
 *  companies' models) speak the OpenAI API at a known address; Anthropic goes through its own SDK; Custom is any other OpenAI-compatible URL. */
export type Provider = "ollama" | "lmstudio" | "llamacpp" | "openai" | "openrouter" | "anthropic" | "custom";

export type ProviderInfo = {
  id: Provider;
  name: string;
  /** Default address. Local providers can override it; Custom has none. */
  baseUrl: string;
  local: boolean;
  /** Shows the API key field. */
  apiKey: boolean;
  /** "optional": with no model chosen, the server answers with the model it has loaded. */
  model: "required" | "optional";
};

export const PROVIDERS: ProviderInfo[] = [
  { id: "ollama", name: "Ollama", baseUrl: "http://localhost:11434/v1", local: true, apiKey: false, model: "required" },
  { id: "lmstudio", name: "LM Studio", baseUrl: "http://localhost:1234/v1", local: true, apiKey: false, model: "optional" },
  { id: "llamacpp", name: "llama.cpp", baseUrl: "http://localhost:8080/v1", local: true, apiKey: false, model: "optional" },
  { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", local: false, apiKey: true, model: "required" },
  { id: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", local: false, apiKey: true, model: "required" },
  { id: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com", local: false, apiKey: true, model: "required" },
  { id: "custom", name: "Custom", baseUrl: "", local: false, apiKey: true, model: "required" },
];

export function providerInfo(id: Provider): ProviderInfo {
  return PROVIDERS.find((p) => p.id === id) ?? PROVIDERS[PROVIDERS.length - 1];
}

/** Whether a send needs a model id (LM Studio and llama.cpp use the loaded one). */
export function needsModel(settings: Pick<Settings, "provider">) {
  return providerInfo(settings.provider).model === "required";
}

/** No model to send to: one is needed and none is chosen. A chosen model whose server is down for
 *  now still counts as set up, as does a server that answers with whatever it has loaded. */
export function needsFirstModel(settings: Pick<Settings, "provider" | "model">) {
  return needsModel(settings) && !settings.model;
}

/** Guesses the provider from a server address (settings saved before providers existed). */
export function inferProvider(baseUrl: string): Provider {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return "custom";
  }
  if (url.hostname === "api.openai.com") return "openai";
  if (url.hostname === "openrouter.ai") return "openrouter";
  if (url.hostname === "api.anthropic.com") return "anthropic";
  if (url.hostname === "localhost" || url.hostname === "127.0.0.1") {
    const local = PROVIDERS.find((p) => p.local && new URL(p.baseUrl).port === url.port);
    if (local) return local.id;
  }
  return "custom";
}

export const ANTHROPIC_DEFAULT_MODEL = "claude-opus-5-5";

/** Widgets in replies: none, through tool calls, or as ```ui JSON fences in the text (for models
 *  that call tools poorly, and for Anthropic, which stays on its own text-only path). */
export type Interactive = "off" | "tools" | "json";

/** Light or dark, or follow the system (the desktop app's menus and dialogs follow it too). */
export type Theme = "system" | "light" | "dark";

export type Settings = {
  provider: Provider;
  /** The server address in use: the provider's default, a local override, or a Custom URL. */
  baseUrl: string;
  apiKey: string;
  /** Empty means "the loaded model" on providers where the model is optional. */
  model: string;
  /** A PROMPT_PRESETS id, or "custom". */
  promptId: string;
  /** The chosen preset's text, or the custom text; sent as the system message. */
  systemPrompt: string;
  /** What the Custom choice holds, kept while a preset is picked. */
  customPrompt: string;
  connection: Connection;
  interactive: Interactive;
  /** Context window per model id ("*" for "the loaded model"), for fitting project files in.
   *  Missing: DEFAULT_CONTEXT_TOKENS (src/lib/context.ts). */
  contextLengths?: Record<string, number>;
  /** Sampling temperature sent with each message. Missing: none is sent (the server's default). */
  temperature?: number;
  /** Missing: "system". */
  theme?: Theme;
  /** What Chat calls the person (the greeting on a new chat); never sent to the model. */
  name?: string;
  /** What the person wrote for models to know in every chat (src/lib/memory.ts). */
  memory?: string;
  /** The approval mode new agent chats start with when their project sets none (default "ask"). */
  approvalMode?: ApprovalMode;
  /** Address, key and model last used with each provider, restored when switching back. */
  providers: Partial<Record<Provider, { baseUrl: string; apiKey: string; model: string }>>;
};

export const DEFAULT_SETTINGS: Settings = {
  provider: "ollama",
  baseUrl: "http://localhost:11434/v1",
  apiKey: "",
  model: "",
  promptId: PROMPT_PRESETS[0].id,
  systemPrompt: PROMPT_PRESETS[0].text,
  customPrompt: "",
  connection: "auto",
  interactive: "json",
  providers: {},
};
