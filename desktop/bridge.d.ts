// The contract between the page and the desktop app: what desktop/preload.cjs puts on
// window.chatAppDesktop. The website has no such object, and older app builds may lack methods,
// so the page checks for each method before using it. Import the type from here:
//   import type { ChatAppDesktop } from "../../desktop/bridge";

export type MenuAction =
  | "new-chat"
  | "settings"
  | "toggle-sidebar"
  | "find"
  | "open-chat-window"
  | "export-chats"
  | "import-chats";
export type ModelServerId = "ollama" | "lmstudio";

export interface ModelServer {
  id: ModelServerId;
  name: string;
  /** Its CLI (`ollama` / `lms`) was found on the login shell's PATH or where its installer puts it. */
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
  /** macOS's open dialog for one .json file (up to 200 MB); its name and text, or null when
   *  cancelled. */
  openChatsFile?(): Promise<{ name: string; text: string } | null>;

  // 4 · Secrets, encrypted with a key in the macOS Keychain. Names: [A-Za-z0-9._:-]{1,128}.
  getSecret?(name: string): Promise<string | null>;
  /** null or "" deletes. Rejects if encryption isn't available. */
  setSecret?(name: string, value: string | null): Promise<void>;

  // 5 · Menus and theme
  /** Menu commands for this window. While nothing listens, the app sends the page's own
   *  shortcuts instead (⌘⇧O, ⌘B, ⌘,), and "open-chat-window" opens a new empty window. */
  onMenuAction?(cb: (action: MenuAction) => void): Unsubscribe;
  /** Sets nativeTheme.themeSource, so menus, dialogs and the window background follow the page. */
  setThemeSource?(source: "system" | "light" | "dark"): void;

  // 6 · Quit guard
  /** Report streaming; ⌘Q or closing a busy window then asks first (with "Don't ask again"). */
  setBusy?(busy: boolean): void;

  // 7 · Local model servers
  modelServers?(): Promise<ModelServer[]>;
  /** Resolves once its /v1/models answers; rejects with a readable message otherwise. */
  startModelServer?(id: ModelServerId): Promise<void>;
  /** Ollama: only one this app started. LM Studio: `lms server stop`. */
  stopModelServer?(id: ModelServerId): Promise<void>;

  // 8 · Prompt links: chat://new?prompt=…&model=…
  /** Fill a new chat's draft; never send it. Links that arrive before anything listens are held. */
  onOpenPrompt?(cb: (p: { prompt: string; model?: string }) => void): Unsubscribe;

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

  // 14 · Project folders. The app keeps which folder belongs to which project (ids:
  // [A-Za-z0-9_-]{1,128}); the page only ever names the project.
  /** macOS's open dialog for one folder; its real path once remembered, or null when cancelled. */
  pickProjectFolder?(projectId: string): Promise<string | null>;
  /** The folder remembered for the project, or null. */
  projectFolder?(projectId: string): Promise<string | null>;
  forgetProjectFolder?(projectId: string): Promise<void>;
  /** Files under the folder (paths relative to it, "/"-separated; no hidden, .git, node_modules or
   *  build folders; at most 2000). Rejects if the project has no folder. */
  listProjectFiles?(projectId: string): Promise<ProjectFolderListing>;
  /** A text file's contents (up to 2 MB). Rejects for paths that resolve outside the folder,
   *  symlinks included, and for binary files. */
  readProjectFile?(projectId: string, relPath: string): Promise<string>;
  /** Shows the folder in Finder. */
  openProjectFolder?(projectId: string): Promise<void>;
}

export interface ProjectFolderListing {
  folder: string;
  files: { path: string; size: number }[];
  /** More files than were listed. */
  truncated: boolean;
}

declare global {
  interface Window {
    chatAppDesktop?: ChatAppDesktop;
  }
}
