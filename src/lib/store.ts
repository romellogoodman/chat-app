"use client";
// Chats and settings live in localStorage, so the hosted site and the desktop app work the same
// way with no database. The desktop app always serves on the same port, so its origin (and so its
// storage) stays put between launches.
import { useSyncExternalStore } from "react";
import type {} from "../../desktop/bridge";
import { setStanding } from "./notices";
import { PROMPT_PRESETS } from "./prompts";
import { DEFAULT_SETTINGS, inferProvider, type Chat, type Project, type Provider, type Settings } from "./types";

const CHATS_KEY = "chat-app:chats";
const SETTINGS_KEY = "chat-app:settings";
const PROJECTS_KEY = "chat-app:projects";

/** Agent chats that are working or waiting for an answer (desktop; not saved). */
export type AgentStatus = "running" | "waiting";

type State = {
  chats: Chat[];
  projects: Project[];
  settings: Settings;
  loaded: boolean;
  agentStatus: Record<string, AgentStatus>;
};

let state: State = { chats: [], projects: [], settings: DEFAULT_SETTINGS, loaded: false, agentStatus: {} };
const listeners = new Set<() => void>();
let viewing: string | null = null;
const SERVER_STATE: State = state;

function load() {
  if (state.loaded || typeof window === "undefined") return;
  let chats: Chat[] = [];
  let settings = DEFAULT_SETTINGS;
  let projects: Project[] = [];
  try {
    chats = JSON.parse(localStorage.getItem(CHATS_KEY) || "[]");
  } catch {}
  try {
    projects = JSON.parse(localStorage.getItem(PROJECTS_KEY) || "[]");
    if (!Array.isArray(projects)) projects = [];
  } catch {}
  try {
    const saved = localStorage.getItem(SETTINGS_KEY);
    if (saved) settings = migrate(JSON.parse(saved));
  } catch {}
  state = { chats, projects, settings, loaded: true, agentStatus: {} };
  if (keychain()) void loadKeys();
}

// ── API keys in the desktop app ─────────────────────────────────────────────────────────────────
// There they're kept encrypted by the app (a key in the macOS Keychain) instead of in localStorage.
// Keys saved in localStorage before move over once. If the app can't encrypt, they stay in
// localStorage, as on the website.

const KEYS_SECRET = "api-keys";
type Keys = { apiKey: string; providers: Partial<Record<Provider, string>> };

const keychain = () => {
  const d = typeof window === "undefined" ? undefined : window.chatAppDesktop;
  return d?.getSecret && d.setSecret ? d : null;
};
/** "loading" until the stored keys are read; "off" on the website or if the app can't encrypt. */
let keysAt: "off" | "loading" | "keychain" = "off";
/** What the app holds now, so unchanged keys aren't written again. */
let savedKeys: string | null = null;

function keysOf(s: Settings): Keys {
  const providers: Keys["providers"] = {};
  for (const [id, p] of Object.entries(s.providers)) if (p?.apiKey) providers[id as Provider] = p.apiKey;
  return { apiKey: s.apiKey, providers };
}

function withKeys(s: Settings, keys: Keys): Settings {
  const providers = { ...s.providers };
  for (const [id, p] of Object.entries(providers)) {
    if (p) providers[id as Provider] = { ...p, apiKey: keys.providers[id as Provider] ?? "" };
  }
  return { ...s, apiKey: keys.apiKey, providers };
}

const noKeys: Keys = { apiKey: "", providers: {} };

async function loadKeys() {
  keysAt = "loading";
  let stored: Keys = noKeys;
  try {
    const raw = await keychain()!.getSecret!(KEYS_SECRET);
    if (raw) {
      stored = { ...noKeys, ...JSON.parse(raw) };
      savedKeys = raw;
    }
  } catch {
    keysAt = "off";
    persist(); // anything changed while loading
    return;
  }
  keysAt = "keychain";
  // A key here (from localStorage before the move, or typed while loading) wins over the stored one.
  const here = keysOf(state.settings);
  const merged: Keys = {
    apiKey: here.apiKey || stored.apiKey,
    providers: { ...stored.providers, ...here.providers },
  };
  // Saving moves any key out of localStorage.
  set({ settings: withKeys(state.settings, merged) });
}

/** Writes changed keys to the app; if that fails, they go back into localStorage. */
function saveKeys() {
  if (keysAt !== "keychain") return;
  const keys = keysOf(state.settings);
  const empty = !keys.apiKey && !Object.keys(keys.providers).length;
  const text = empty ? null : JSON.stringify(keys);
  if (text === savedKeys) return;
  savedKeys = text;
  keychain()!.setSecret!(KEYS_SECRET, text).catch((e) => {
    console.warn("Couldn't save API keys in the Keychain; keeping them in this app's storage", e);
    keysAt = "off";
    savedKeys = null;
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings));
  });
}

/** Where API keys are saved: true in the desktop app (encrypted with a Keychain key). */
export function keysInKeychain() {
  return keysAt !== "off";
}

/** Fills in fields added since the settings were saved, and refreshes a preset's text. */
function migrate(saved: Partial<Settings>): Settings {
  const settings = { ...DEFAULT_SETTINGS, ...saved };
  if (!saved.provider) settings.provider = inferProvider(settings.baseUrl);
  if (!saved.promptId) {
    // Before the picker the prompt was free text: keep it as Custom (empty means none).
    const text = saved.systemPrompt ?? "";
    const preset = PROMPT_PRESETS.find((p) => p.text === text);
    settings.promptId = preset?.id ?? "custom";
    settings.systemPrompt = text;
    if (!preset) settings.customPrompt = text;
  }
  const preset = PROMPT_PRESETS.find((p) => p.id === settings.promptId);
  if (preset) settings.systemPrompt = preset.text;
  return settings;
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;
/** The chats that are kept: every one but the incognito ones. */
export function savedChats() {
  const { chats } = state;
  return chats.some((c) => c.private) ? chats.filter((c) => !c.private) : chats;
}

function persist() {
  // Streaming updates arrive many times a second; write at most every 300ms.
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    localStorage.setItem(PROJECTS_KEY, JSON.stringify(state.projects));
    // While the app's keys are loading, what's in localStorage stays as it was.
    const settings = keysAt === "off" ? state.settings : withKeys(state.settings, noKeys);
    if (keysAt !== "loading") localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    saveKeys();
    try {
      // Incognito chats are never written.
      localStorage.setItem(CHATS_KEY, JSON.stringify(savedChats()));
      setStanding("storage", false);
    } catch (e) {
      // Pictures fill localStorage fastest (about 5 MB per site): keep the chats in this tab and
      // say so across the top of the chat, rather than lose the settings write too.
      console.warn("Couldn't save chats (storage full?)", e);
      setStanding("storage", true);
    }
  }, 300);
}

function set(next: Partial<State>) {
  state = { ...state, ...next };
  persist();
  listeners.forEach((l) => l());
}

export function useStore() {
  return useSyncExternalStore(
    (l) => {
      load();
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => {
      load();
      return state;
    },
    () => SERVER_STATE,
  );
}

// The sidebar only shows each chat's id, title, time, project and pin, so it gets a list that keeps
// its identity while a reply streams into one chat. Its Chat objects may hold stale messages: read
// only those fields from it.
let list = { from: [] as Chat[], key: "", chats: [] as Chat[] };
function getChatList() {
  const { chats } = getState();
  if (list.from === chats) return list.chats;
  const shown = savedChats();
  const key = shown
    .map((c) => `${c.id}\u0000${c.title}\u0000${c.updatedAt}\u0000${c.projectId ?? ""}\u0000${c.pinnedAt ?? ""}\u0000${c.agent ? 1 : 0}\u0000${c.unread ? 1 : 0}`)
    .join("\u0001");
  list = { from: chats, key, chats: key === list.key ? list.chats : shown };
  return list.chats;
}
const SERVER_LIST: Chat[] = [];

export function useChatList() {
  return useSyncExternalStore(
    (l) => {
      load();
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getChatList,
    () => SERVER_LIST,
  );
}

export function getState() {
  load();
  return state;
}

export const actions = {
  setSettings(patch: Partial<Settings>) {
    // A new address without a provider (first-run server discovery) names its own provider.
    if (patch.baseUrl && !patch.provider) patch = { ...patch, provider: inferProvider(patch.baseUrl) };
    set({ settings: { ...getState().settings, ...patch } });
  },
  /** Puts back settings as they were (Settings' Undo), fields missing then included. */
  restoreSettings(settings: Settings) {
    set({ settings });
  },
  upsertChat(chat: Chat) {
    const chats = getState().chats.filter((c) => c.id !== chat.id);
    set({ chats: [chat, ...chats].sort((a, b) => b.updatedAt - a.updatedAt) });
  },
  updateChat(id: string, fn: (chat: Chat) => Chat) {
    set({ chats: getState().chats.map((c) => (c.id === id ? fn(c) : c)) });
  },
  /** Forgets every incognito chat but the one on screen. */
  dropPrivateChats(keepId: string | null) {
    const { chats } = getState();
    if (chats.some((c) => c.private && c.id !== keepId)) set({ chats: chats.filter((c) => !c.private || c.id === keepId) });
  },
  /** Which chat is on screen (ChatApp says), so a reply landing there isn't called unread. */
  setViewing(id: string | null) {
    viewing = id;
  },
  /** A reply finished in `id`: unread unless the person is looking at that chat right now. */
  noteReply(id: string) {
    if (id === viewing && typeof document !== "undefined" && document.hasFocus()) return;
    actions.setUnread(id, true);
  },
  setUnread(id: string, unread: boolean) {
    const chat = getState().chats.find((c) => c.id === id);
    if (!chat || Boolean(chat.unread) === unread || chat.private) return;
    actions.updateChat(id, (c) => {
      const next = { ...c };
      if (unread) next.unread = true;
      else delete next.unread;
      return next;
    });
  },
  deleteChat(id: string) {
    set({ chats: getState().chats.filter((c) => c.id !== id) });
  },
  /** Puts a deleted chat back where it was in the list (Undo). */
  restoreChat(chat: Chat, index: number) {
    const chats = getState().chats;
    if (chats.some((c) => c.id === chat.id)) return;
    set({ chats: [...chats.slice(0, index), chat, ...chats.slice(index)] });
  },
  setAgentStatus(chatId: string, status: AgentStatus | null) {
    const current = getState().agentStatus;
    if ((current[chatId] ?? null) === status) return;
    const next = { ...current };
    if (status) next[chatId] = status;
    else delete next[chatId];
    state = { ...state, agentStatus: next }; // not saved: no persist()
    listeners.forEach((l) => l());
  },
  /** Pinning doesn't move a chat in time: updatedAt stays. */
  pinChat(id: string, pinned: boolean) {
    set({
      chats: getState().chats.map((c) => (c.id === id ? { ...c, pinnedAt: pinned ? Date.now() : undefined } : c)),
    });
  },
  pinProject(id: string, pinned: boolean) {
    set({
      projects: getState().projects.map((p) => (p.id === id ? { ...p, pinnedAt: pinned ? Date.now() : undefined } : p)),
    });
  },
  /** Moves a chat into a project, or out of one with null. */
  moveChatToProject(id: string, projectId: string | null) {
    set({
      chats: getState().chats.map((c) => (c.id === id ? { ...c, projectId: projectId ?? undefined } : c)),
    });
  },
  createProject(fields: Partial<Project> & { name: string }): Project {
    const now = Date.now();
    const project: Project = { id: uid(), instructions: "", files: [], createdAt: now, updatedAt: now, ...fields };
    set({ projects: [project, ...getState().projects] });
    return project;
  },
  updateProject(id: string, fn: (project: Project) => Project) {
    set({
      projects: getState().projects.map((p) => (p.id === id ? { ...fn(p), updatedAt: Date.now() } : p)),
    });
  },
  /** Deletes the project; its chats stay, as loose chats. (Its files are removed by the caller.) */
  deleteProject(id: string) {
    set({
      projects: getState().projects.filter((p) => p.id !== id),
      chats: getState().chats.map((c) => (c.projectId === id ? { ...c, projectId: undefined } : c)),
    });
  },
  /** Merges imported projects by id, like chats: new ones are added, one already here is
   *  replaced only when the imported copy is newer. Nothing is deleted. */
  importProjects(incoming: Project[]) {
    const byId = new Map(getState().projects.map((p) => [p.id, p]));
    const result = { added: 0, updated: 0, skipped: 0 };
    for (const p of incoming) {
      const here = byId.get(p.id);
      if (!here) result.added++;
      else if (p.updatedAt > here.updatedAt) result.updated++;
      else {
        result.skipped++;
        continue;
      }
      byId.set(p.id, p);
    }
    if (result.added + result.updated) set({ projects: [...byId.values()] });
    return result;
  },
  /** Merges imported chats by id: new ones are added, one already here is replaced only when the
   *  imported copy is newer, and nothing is deleted. Saves at once, and throws (changing nothing)
   *  if storage is full. */
  importChats(incoming: Chat[]) {
    const byId = new Map(getState().chats.map((c) => [c.id, c]));
    const result = { added: 0, updated: 0, skipped: 0 };
    // A file holding the same chat twice: its newest copy counts.
    const newest = new Map<string, Chat>();
    for (const c of incoming) {
      const seen = newest.get(c.id);
      if (!seen || c.updatedAt > seen.updatedAt) newest.set(c.id, c);
    }
    for (const c of newest.values()) {
      const here = byId.get(c.id);
      if (!here) result.added++;
      else if (c.updatedAt > here.updatedAt) result.updated++;
      else {
        result.skipped++;
        continue;
      }
      byId.set(c.id, c);
    }
    if (result.added + result.updated === 0) return result;
    const chats = [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    try {
      localStorage.setItem(CHATS_KEY, JSON.stringify(chats));
    } catch {
      throw new Error(
        "There isn't room in this browser's storage for these chats (pictures take the most). Nothing was imported.",
      );
    }
    set({ chats });
    return result;
  },
};

export function uid() {
  return crypto.randomUUID();
}
