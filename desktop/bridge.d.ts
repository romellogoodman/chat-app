// The contract between the page and the desktop app: what desktop/preload.cjs puts on
// window.chatAppDesktop. The website has no such object, and older app builds may lack methods,
// so the page checks for each method before using it. Import the type from here:
//   import type { ChatAppDesktop } from "../../desktop/bridge";

export type MenuAction =
  | "new-chat"
  | "settings"
  | "toggle-sidebar"
  | "find"
  | "search"
  | "open-chat-window"
  | "export-chats"
  | "import-chats";
export type ModelServerId = "ollama" | "lmstudio" | "llamacpp";

export interface ModelServer {
  id: ModelServerId;
  name: string;
  /** Its CLI (`ollama` / `lms` / `llama-server`) was found on the login shell's PATH or where its installer puts it. */
  installed: boolean;
  /** `${baseUrl}/models` answered just now. */
  running: boolean;
  /** This app started it (and, for Ollama, will stop it on quit). */
  startedByApp: boolean;
  /** e.g. "http://localhost:11434/v1"; LM Studio's port is read from `lms server status`. */
  baseUrl: string;
}

/** One pick from the attach dialog. */
export type PickedAttachment =
  | { kind: "file"; name: string; size: number; bytes: Uint8Array }
  | { kind: "folder"; name: string; path: string; entries: string[]; more: number }
  | { kind: "refused"; name: string; reason: string };

export interface UpdateCheck {
  state: "none-configured" | "up-to-date" | "available" | "error";
  /** The feed's version when "available"; the running version when "up-to-date". */
  version?: string;
  /** Plain-language detail for "none-configured" and "error". */
  message?: string;
}

export interface DictateAnywhereStatus {
  /** The switch in Settings (off by default). */
  on: boolean;
  /** This copy of Chat has its helper (Chat Dictation.app). */
  available: boolean;
  /** Chat Dictation has Accessibility; null while off or starting. */
  trusted: boolean | null;
  /** The key is being watched. */
  listening: boolean;
  shortcut: { dictate: string; ask: string };
  /** Why it can't run, in a sentence. */
  problem?: string;
}

/** What the app tells the pill's page, one take (`take`) at a time. */
export type DictateCommand =
  | { type: "start"; take: number; mode: "dictate" | "ask" }
  | { type: "mode"; take: number; mode: "ask" }
  | { type: "cancel"; take: number }
  /** Let go: transcribe, and for "ask" write with the words as the instruction and `selection`
   *  (the front app's selected text, when it says) as what they're about. */
  | { type: "stop"; take: number; mode: "dictate" | "ask"; selection: string | null; app: string | null }
  | { type: "notice"; take: number; text: string };

/** Call it to stop listening. */
export type Unsubscribe = () => void;

export interface ChatAppDesktop {
  platform: string;
  /** The desktop app's version (desktop/package.json). */
  version: string;

  // 1 · Attention
  /** Dock badge (e.g. "1" or "•"); null clears it. Bounces the Dock icon once if no window is focused.
   *  The app clears it itself when one of its windows is focused. */
  setBadge?(text: string | null): void;

  // 2 · Files
  /** The real path of a dropped or picked File ("" if it has none, e.g. made in the page). */
  getPathForFile?(file: File): string;
  /** macOS's open dialog for files and folders together; [] when cancelled. Files (up to 20 MB)
   *  come back with their bytes, folders with their path and top-level names (up to 200; dirs end
   *  in "/"). */
  pickAttachments?(): Promise<PickedAttachment[]>;

  // 3 · Chat files (export and import)
  /** macOS's save dialog, starting in Downloads with `name` (.json or .md only), then writes
   *  `text` there. The saved file's name, or null when cancelled. */
  saveFile?(name: string, text: string): Promise<string | null>;
  /** Older app builds only; openImportFile replaced it. macOS's open dialog for one .json file (up
   *  to 200 MB) or a ChatGPT/Claude export .zip (its conversations.json, read with unzip); its name
   *  and text, or null when cancelled. */
  openChatsFile?(): Promise<{ name: string; text: string } | null>;
  /** macOS's save dialog, starting in Downloads with `name` (.zip only), then writes `bytes` there
   *  (up to 2 GB). The saved file's name, or null when cancelled. */
  saveBytes?(name: string, bytes: Uint8Array): Promise<string | null>;
  /** openChatsFile, except that one of Chat's own .zip exports (chats.json at its top, up to 2 GB)
   *  comes back whole as bytes, for the page to read with its pictures. */
  openImportFile?(): Promise<{ name: string; text: string } | { name: string; bytes: Uint8Array } | null>;

  // 4 · Secrets, encrypted with a key in the macOS Keychain. Names: [A-Za-z0-9._:-]{1,128}.
  getSecret?(name: string): Promise<string | null>;
  /** null or "" deletes. Rejects if encryption isn't available. */
  setSecret?(name: string, value: string | null): Promise<void>;

  // 5 · Menus and theme
  /** Menu commands for this window. While nothing listens, the app sends the page's own
   *  shortcuts instead (⌘⇧O, ⌘B, ⌘,), and "open-chat-window" opens a new empty window. An action
   *  chosen with every window closed comes once a new one listens here and for onQuickReply. */
  onMenuAction?(cb: (action: MenuAction) => void): Unsubscribe;
  /** Sets nativeTheme.themeSource, so menus, dialogs and the window background follow the page. */
  setThemeSource?(source: "system" | "light" | "dark"): void;

  // 6 · Quit guard
  /** Report streaming; ⌘Q or closing a busy window then asks first (with "Don't ask again"). */
  setBusy?(busy: boolean): void;

  // 7 · Local model servers
  modelServers?(): Promise<ModelServer[]>;
  /** Resolves once its /v1/models answers; rejects with a readable message otherwise. llama.cpp
   *  always rejects (it needs a model to start with; older app builds don't list it). */
  startModelServer?(id: ModelServerId): Promise<void>;
  /** Ollama: only one this app started. LM Studio: `lms server stop`. */
  stopModelServer?(id: ModelServerId): Promise<void>;

  // 8 · Prompt links: chat://new?prompt=…&model=…
  /** Fill a new chat's draft; links never send it. `send` is set only for words typed into quick
   *  entry (⌥Space), which start the chat and send. Held until something listens. */
  onOpenPrompt?(cb: (p: { prompt: string; model?: string; send?: boolean }) => void): Unsubscribe;
  /** Files and folders sent from Finder (Send to Chat), dropped on the Dock icon or opened with
   *  Chat, read like the attach dialog's picks: attach them to a new chat's draft. Held until
   *  something listens. */
  onOpenFiles?(cb: (picks: PickedAttachment[]) => void): Unsubscribe;

  // 16 · Quick entry: the floating box at BASE/quick (desktop/lib/quick-entry.mjs)
  /** The global shortcut in use ("⌥Space", or "⌃⌥Space" when another app holds ⌥Space); null when
   *  neither could be registered. */
  quickEntryShortcut?(): Promise<string | null>;
  /** From the quick entry box only: hide it, start a new chat in the main window and send `text`. */
  quickSubmit?(text: string): void;
  /** From the quick entry box only: the newest saved plain chats (no agent or incognito ones). */
  quickRecentChats?(): Promise<{ id: string; title: string }[]>;
  /** From the quick entry box only: hide it and send `text` to that chat in the main window.
   *  False: the chat is gone, and nothing was done. */
  quickReply?(chatId: string, text: string): Promise<boolean>;
  /** A window's side of quickReply. Held until something listens. Links never come this way. */
  onQuickReply?(cb: (p: { chatId: string; text: string }) => void): Unsubscribe;
  /** From the quick entry box only. */
  quickHide?(): void;
  /** From the quick entry box only: the height its content wants (clamped by the app). */
  quickResize?(height: number): void;
  /** The quick entry box was shown (focus the field). */
  onQuickShown?(cb: () => void): Unsubscribe;

  // 20 · Dictate anywhere (desktop/lib/dictate-anywhere.mjs, helper/ChatDictation.swift)
  /** Whether it's on, and whether its helper has Accessibility. */
  dictateAnywhere?(): Promise<DictateAnywhereStatus>;
  /** Turns it on or off; turning it on asks macOS for Accessibility (once). */
  setDictateAnywhere?(on: boolean): Promise<DictateAnywhereStatus>;
  /** Adds Chat Dictation to the Accessibility list and opens that pane of System Settings. */
  openAccessibilitySettings?(): Promise<void>;
  /** The status changed (Accessibility granted or taken away, the helper restarted). */
  onDictateAnywhereStatus?(cb: (status: DictateAnywhereStatus) => void): Unsubscribe;
  /** The pill's page (BASE/dictate) only: what to do for a take. */
  onDictate?(cb: (command: DictateCommand) => void): Unsubscribe;
  /** The pill's page only: take `take` is done. `text` is typed into the app that was in front;
   *  `error` (already on the pill) or neither ends the take with nothing typed. */
  dictateDone?(take: number, result: { text?: string; error?: string }): void;

  // 17 · Finder: Send to Chat (two Quick Actions in ~/Library/Services, desktop/lib/services.mjs)
  /** Whether both are there. */
  finderServices?(): Promise<boolean>;
  /** Adds (true) or removes (false) them; resolves to whether they're there now. */
  setFinderServices?(on: boolean): Promise<boolean>;

  // 9 · Windows
  /** Opens BASE/?chat=<id>, or BASE/ for a new chat, in a new window. Ids: [A-Za-z0-9_-]{1,128}. */
  openWindow?(chatId?: string): void;

  // 10 · Find in page (webContents.findInPage)
  find?(text: string, opts?: { forward?: boolean; findNext?: boolean }): void;
  stopFind?(): void;
  onFindResult?(cb: (r: { matches: number; active: number }) => void): Unsubscribe;

  // 11 · Screenshots: `screencapture -i -x` (drag an area, or Space to pick a window)
  /** A PNG data URL, or null if the user pressed Escape. */
  captureScreen?(): Promise<string | null>;
  /** Shots taken with the global hotkey ⌘⇧2; held until something listens. */
  onScreenshot?(cb: (dataUrl: string) => void): Unsubscribe;

  // 12 · Dictation: the page records (MediaRecorder) and transcribes; the app grants the mic.
  /** true once macOS allows the microphone (asks the first time). */
  askMicrophone?(): Promise<boolean>;

  // 13 · Updates
  checkForUpdates?(): Promise<UpdateCheck>;
  /** Downloads the update the last check found, then quits and installs it (needs a signed build).
   *  Rejects with a readable message when it can't. */
  installUpdate?(): Promise<void>;

  // 14 · Project folders. The app keeps which folder belongs to which project (ids:
  // [A-Za-z0-9_-]{1,128}); the page only ever names the project.
  /** macOS's open dialog for one folder; its real path once remembered, or null when cancelled. */
  pickProjectFolder?(projectId: string): Promise<string | null>;
  forgetProjectFolder?(projectId: string): Promise<void>;
  /** Files under the folder (paths relative to it, "/"-separated; no hidden, .git, node_modules or
   *  build folders; at most 2000). Rejects if the project has no folder. */
  listProjectFiles?(projectId: string): Promise<ProjectFolderListing>;
  /** A text file's contents (up to 2 MB). Rejects for paths that resolve outside the folder,
   *  symlinks included, and for binary files. */
  readProjectFile?(projectId: string, relPath: string): Promise<string>;
  /** Shows the folder in Finder. */
  openProjectFolder?(projectId: string): Promise<void>;

  // 15 · Agent chats: pi (`pi --mode rpc`) in the project's folder, one process per chat, with
  // Chat's chat-gate extension asking before edits, writes and shell commands, which run in a
  // sandbox-exec sandbox (writes only in the folder and temp folders; network only if allowed).
  /** What an agent chat needs, checked before starting: pi, the folder's git state, the model's
   *  context length (LM Studio reports it) and loaded models with more room. */
  agentPreflight?(projectId: string, model: AgentModel): Promise<AgentPreflight>;
  /** Starts (or restarts) the chat's agent. Rejects with a readable reason (no pi, no folder…). */
  startAgent?(chatId: string, options: AgentStartOptions): Promise<{ pid: number }>;
  /** Whether the chat's agent process is up (it may be idle). */
  agentRunning?(chatId: string): Promise<boolean>;
  /** Whether the chat's agent process is up, and whether it's in the middle of a run. */
  agentState?(chatId: string): Promise<{ alive: boolean; busy: boolean }>;
  /** Network for the chat's sandboxed shell commands, from its next command on. */
  setAgentNetwork?(chatId: string, allowed: boolean): Promise<boolean>;
  /** A new prompt when idle; a steer while it works. */
  sendToAgent?(chatId: string, message: string): Promise<{ disposition: string }>;
  /** Answers an approval card; null cancels it. */
  answerApproval?(chatId: string, requestId: string, value: AgentAnswer | null): Promise<boolean>;
  /** Answers the agent's question in the person's words. It allows nothing. */
  answerQuestion?(chatId: string, requestId: string, text: string): Promise<boolean>;
  /** Stops the current run (the process stays). Resolves to the queued messages pi never read,
   *  oldest first; they're cleared, not sent later. */
  abortAgent?(chatId: string): Promise<string[]>;
  /** Ends the process: stdin closed, then SIGTERM, then SIGKILL. */
  stopAgent?(chatId: string): Promise<void>;
  onAgentEvent?(cb: (e: { chatId: string; event: AgentEvent }) => void): Unsubscribe;
  /** A git checkpoint of the folder (null if it isn't a git repository). */
  agentCheckpoint?(chatId: string, projectId: string): Promise<AgentCheckpoint | null>;
  /** The folder's changes from a checkpoint to `end` (another), or to the folder as it is now. */
  agentChanges?(projectId: string, sha: string, end?: string): Promise<AgentChanges>;
  /** Puts the folder back to the checkpoint; with dryRun (the default) only lists what it would do. */
  agentUndo?(projectId: string, sha: string, dryRun?: boolean): Promise<{ files: { path: string; action: "restore" | "delete" }[] }>;
  /** Opens a file of the project in its default app, or shows it in Finder with reveal. */
  openProjectPath?(projectId: string, relPath: string, reveal?: boolean): Promise<void>;

  // 18 · Chats and projects in userData/chats.db (SQLite, desktop/lib/db.mjs); only the app opens
  // it. Older app builds have no `db`, and keep chats in the page's localStorage.
  db?: ChatsDb;

  // 19 · Sync with the person's own Postgres (desktop/lib/sync.mjs). Older builds have no `sync`.
  sync?: ChatsSync;
}

export interface SyncStatus {
  /** off: no database; syncing: one is running; ok: the last one worked; error: it didn't. */
  state: "off" | "syncing" | "ok" | "error";
  /** When a sync last finished well (ms), kept across restarts. */
  lastSyncedAt: number | null;
  /** What went wrong, in plain words (never the connection string). */
  error: string | null;
  /** The database's host name, to show which one. */
  host: string | null;
}

export interface ChatsSync {
  status(): Promise<SyncStatus>;
  /** Throws a plain sentence when the database can't be used. */
  test(url: string): Promise<void>;
  /** Tests, keeps the string in the Keychain-encrypted secrets, and runs a first two-way sync. */
  connect(url: string): Promise<SyncStatus>;
  /** Forgets the string; this Mac's chats stay. */
  disconnect(): Promise<void>;
  now(): Promise<SyncStatus>;
  onStatus(cb: (status: SyncStatus) => void): Unsubscribe;
}

/** A chat or project as chats.db keeps it: the page's own object, pictures as `picture:<hash>`. */
export type DbItem = { id: string; updatedAt: number } & Record<string, unknown>;

export interface DbPicture {
  /** SHA-256 of the bytes, hex. */
  hash: string;
  mime: string;
  bytes: Uint8Array;
}

export interface DbChanges {
  chats: DbItem[];
  projects: DbItem[];
  deletedChats: string[];
  deletedProjects: string[];
}

export interface ChatsDb {
  /** Chats and projects that aren't deleted, and the pictures the chats refer to. */
  load(): Promise<{ chats: DbItem[]; projects: DbItem[]; pictures: DbPicture[] }>;
  /** All or nothing, in one transaction. `pictures`: ones the database may not have yet (checked
   *  against their hash). Deletes leave tombstones. The app's other windows get the changes. */
  save(changes: DbChanges, pictures?: DbPicture[]): Promise<void>;
  /** The pictures it has, of those asked for. */
  pictures(hashes: string[]): Promise<DbPicture[]>;
  /** Another window saved. */
  onChange(cb: (changes: DbChanges) => void): Unsubscribe;
}

export type AgentAnswer = "Allow once" | "Allow in this chat" | "Deny";

export interface AgentModel {
  /** "anthropic" runs pi's own Anthropic provider; anything else is an OpenAI-compatible server. */
  provider?: "openai" | "anthropic";
  baseUrl: string;
  apiKey?: string;
  model: string;
  contextWindow?: number;
}

export interface AgentStartOptions {
  projectId: string;
  model: AgentModel;
  /** Appended to pi's system prompt (the global prompt and the project's instructions). */
  instructions?: string;
  /** pi's session to resume (from an earlier "session" event). */
  sessionFile?: string;
  mode?: "ask" | "edits" | "all";
  /** Kinds already allowed for the whole chat. */
  allowed?: ("edits" | "bash")[];
  /** Shell commands may reach the network (they run sandboxed without it otherwise). */
  network?: boolean;
  /** An incognito chat: notifications about it can't open it by address. */
  private?: boolean;
}

export interface AgentPreflight {
  /** pi's path, or null when it isn't installed. */
  pi: string | null;
  installHint: string;
  folder: string | null;
  git:
    | { repo: false }
    | { repo: true; top: string; branch: string | null; changed: number; files: number; ignored: number };
  /** The model's context length as the server reports it, or null. */
  context: number | null;
  /** Other loaded models with a bigger context. */
  larger: { id: string; context: number }[];
}

export interface AgentCheckpoint {
  sha: string;
  at: number;
}

export interface AgentChanges {
  files: { path: string; added: number; removed: number; status: "added" | "modified" | "deleted"; binary?: boolean }[];
  patch: string;
  truncated: boolean;
}

/** How a gated tool was let through. */
export type AgentAllowed = "once" | "chat" | "auto" | "denied" | "cancelled" | "blocked" | "not-gated";

export interface AgentToolResult {
  text: string;
  /** edit: a unified diff of the change. */
  patch?: string;
  exitCode?: number;
}

/** What desktop/lib/agent.mjs forwards from pi. */
export type AgentEvent =
  | { type: "start"; at: number }
  | { type: "message-start" }
  /** pi has read a message sent while it was working: what follows answers it. */
  | { type: "steer-read"; text: string }
  | { type: "text"; index: number; delta: string }
  | { type: "thinking"; index: number; delta: string }
  | { type: "tool-call"; id: string; name: string }
  | {
      type: "message";
      message: {
        content: (
          | { type: "text"; text: string }
          | { type: "thinking"; text: string }
          | { type: "toolCall"; id: string; name: string; args: Record<string, unknown> }
        )[];
        stopReason?: string;
        error?: string;
        usage?: { input: number; output: number };
      };
    }
  | { type: "tool-start"; id: string; name: string; args: Record<string, unknown> }
  | { type: "tool-update"; id: string; result?: AgentToolResult }
  | { type: "tool-end"; id: string; name: string; result?: AgentToolResult; isError: boolean; allowed: AgentAllowed }
  | {
      type: "approval";
      requestId: string;
      toolCallId?: string;
      tool?: string;
      path?: string;
      command?: string;
      options: string[];
    }
  /** The model asked the person something (chat-gate's ask_user); answered with answerQuestion. */
  | { type: "question"; requestId: string; toolCallId: string; question: string; options: string[] }
  /** A notification about this chat was clicked: show it. */
  | { type: "open" }
  | { type: "settled"; aborted: boolean; ms: number; tools: number; failed?: boolean; stopped?: boolean }
  | { type: "session"; sessionFile: string; sessionId?: string }
  | { type: "notice"; text: string }
  | { type: "error"; text: string }
  | { type: "exit"; code: number | null; signal: string | null; stderr?: string; busy?: boolean; stopped?: boolean };

export interface ProjectFolderListing {
  folder: string;
  files: { path: string; size: number }[];
  /** More files than were listed. */
  truncated: boolean;
  /** Files in the folder (in a git repository: the ones git doesn't ignore). */
  total: number;
  /** Entries .gitignore leaves out (0 outside git). */
  ignored: number;
  git: boolean;
}

declare global {
  interface Window {
    chatAppDesktop?: ChatAppDesktop;
  }
}
