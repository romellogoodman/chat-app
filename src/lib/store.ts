"use client";
// Chats and projects live in a database (SQLite in the desktop app, IndexedDB in a browser; see
// ./storage), read once at start and then held here; each save hands the database only what
// changed. Settings stay in localStorage: they're small, and layout.tsx's boot script reads the
// theme from there before the page draws.
import { useSyncExternalStore } from "react";
import type {} from "../../desktop/bridge";
import { clearDraft, deleteDraft, forgetDraft, projectDraft, pruneDrafts, restoreDraft, setPrivateDraftCheck } from "./drafts";
import { setStanding } from "./notices";
import { deleteQueue, forgetQueue, pruneQueues, restoreQueue, setPrivateQueueCheck } from "./queue";
import { PROMPT_PRESETS } from "./prompts";
import { openStorage, type ChatStorage } from "./storage";
import { isEmpty, noChanges, type Changes } from "./storage/types";
import { DEFAULT_SETTINGS, inferProvider, type Chat, type Project, type Provider, type Settings } from "./types";

const SETTINGS_KEY = "chat-app:settings";

/** Agent chats that are working or waiting for an answer (desktop; not saved). */
export type AgentStatus = "running" | "waiting";

type State = {
  chats: Chat[];
  projects: Project[];
  settings: Settings;
  /** Settings are read (at once, from localStorage). */
  loaded: boolean;
  /** Chats and projects are read from the database; until then both lists are empty. */
  ready: boolean;
  agentStatus: Record<string, AgentStatus>;
};

let state: State = { chats: [], projects: [], settings: DEFAULT_SETTINGS, loaded: false, ready: false, agentStatus: {} };
const listeners = new Set<() => void>();
let viewing: string | null = null;
const SERVER_STATE: State = state;
const isIncognito = (id: string) => state.chats.some((c) => c.id === id && c.private);
setPrivateDraftCheck(isIncognito);
setPrivateQueueCheck(isIncognito);

function load() {
  if (state.loaded || typeof window === "undefined") return;
  let settings = DEFAULT_SETTINGS;
  try {
    const saved = localStorage.getItem(SETTINGS_KEY);
    if (saved) settings = migrate(JSON.parse(saved));
  } catch {}
  state = { ...state, settings, loaded: true };
  if (keychain()) void loadKeys();
  void openChats();
  // A save still waiting out its pause goes when the page hides or closes.
  window.addEventListener?.("pagehide", flushSave);
  if (typeof document !== "undefined")
    document.addEventListener?.("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushSave();
    });
}

// ── Chats and projects in the database ─────────────────────────────────────────────────────────

let storage: ChatStorage | null = null;
/** What the database holds, by id: the very objects last saved, so a changed chat is one that is
 *  no longer the same object. */
const savedChatById = new Map<string, Chat>();
const savedProjectById = new Map<string, Project>();
let markReady: () => void = () => {};
/** Resolves once the chats have been read. The first getState() starts that. */
export const whenReady = new Promise<void>((resolve) => (markReady = resolve));

const byUpdated = (a: Chat, b: Chat) => b.updatedAt - a.updatedAt;

async function openChats() {
  try {
    storage = await openStorage();
    const snap = await storage.load();
    const chats = new Map(snap.chats.map((c) => [c.id, c]));
    const projects = new Map(snap.projects.map((p) => [p.id, p]));
    for (const c of snap.chats) savedChatById.set(c.id, c);
    for (const p of snap.projects) savedProjectById.set(p.id, p);
    // Anything made before the database answered (a chat started at once) stays.
    for (const c of state.chats) if (!chats.has(c.id)) chats.set(c.id, c);
    for (const p of state.projects) if (!projects.has(p.id)) projects.set(p.id, p);
    state = { ...state, chats: [...chats.values()].sort(byUpdated), projects: [...projects.values()], ready: true };
    storage.subscribe?.(applyRemote);
    // Only after a good read: with no chats to go by, every draft would look left behind.
    pruneDrafts((key) => chats.has(key) || [...projects.keys()].some((id) => projectDraft(id) === key));
    pruneQueues((id) => chats.has(id));
  } catch (e) {
    console.warn("Couldn't read the chats", e);
    setStanding("storage", true);
    state = { ...state, ready: true };
  }
  markReady();
  listeners.forEach((l) => l());
  persist(); // anything changed while loading
}

/** What differs from the database: chats and projects that are new or changed objects, and ids
 *  that are gone. Incognito chats never count. */
function pendingChanges(): Changes {
  const c = noChanges();
  const seen = new Set<string>();
  for (const chat of savedChats()) {
    seen.add(chat.id);
    if (savedChatById.get(chat.id) !== chat) c.chats.push(chat);
  }
  for (const id of savedChatById.keys()) if (!seen.has(id)) c.deletedChats.push(id);
  seen.clear();
  for (const p of state.projects) {
    seen.add(p.id);
    if (savedProjectById.get(p.id) !== p) c.projects.push(p);
  }
  for (const id of savedProjectById.keys()) if (!seen.has(id)) c.deletedProjects.push(id);
  return c;
}

let saving: Promise<void> = Promise.resolve();

/** Saves what changed, one save after another. Rejects when the database refuses, and then counts
 *  those changes as unsaved, so the next save tries them again. */
function saveChats(): Promise<void> {
  const run = saving.then(async () => {
    if (!storage || !state.ready) return;
    const c = pendingChanges();
    if (isEmpty(c)) return;
    // Counted as saved before the write, so edits made meanwhile are seen as new.
    const before = {
      chats: new Map([...c.chats.map((x) => x.id), ...c.deletedChats].map((id) => [id, savedChatById.get(id)])),
      projects: new Map([...c.projects.map((x) => x.id), ...c.deletedProjects].map((id) => [id, savedProjectById.get(id)])),
    };
    for (const chat of c.chats) savedChatById.set(chat.id, chat);
    for (const id of c.deletedChats) savedChatById.delete(id);
    for (const p of c.projects) savedProjectById.set(p.id, p);
    for (const id of c.deletedProjects) savedProjectById.delete(id);
    try {
      await storage.save(c);
      setStanding("storage", false);
    } catch (e) {
      for (const [id, was] of before.chats) {
        if (was) savedChatById.set(id, was);
        else savedChatById.delete(id);
      }
      for (const [id, was] of before.projects) {
        if (was) savedProjectById.set(id, was);
        else savedProjectById.delete(id);
      }
      // Pictures fill a browser's storage fastest: keep the chats in this window and say so
      // across the top of the chat.
      console.warn("Couldn't save chats", e);
      setStanding("storage", true);
      throw e;
    }
  });
  saving = run.catch(() => {});
  return run;
}

/** Another window or tab, or a sync, changed the database: show it here. A chat with edits here
 *  that aren't saved yet keeps them when it's at least as new. */
function applyRemote(c: Changes) {
  const chats = new Map(state.chats.map((x) => [x.id, x]));
  const projects = new Map(state.projects.map((x) => [x.id, x]));
  const dirty = <T,>(saved: Map<string, T>, here: T | undefined, id: string) => here !== undefined && saved.get(id) !== here;
  for (const chat of c.chats) {
    const here = chats.get(chat.id);
    const keepHere = here && dirty(savedChatById, here, chat.id) && here.updatedAt >= chat.updatedAt;
    savedChatById.set(chat.id, chat);
    if (!keepHere) chats.set(chat.id, chat);
  }
  for (const id of c.deletedChats) {
    savedChatById.delete(id);
    chats.delete(id);
    deleteDraft(id);
    deleteQueue(id);
  }
  for (const p of c.projects) {
    savedProjectById.set(p.id, p);
    projects.set(p.id, p);
  }
  for (const id of c.deletedProjects) {
    savedProjectById.delete(id);
    projects.delete(id);
    clearDraft(projectDraft(id));
  }
  state = { ...state, chats: [...chats.values()].sort(byUpdated), projects: [...projects.values()] };
  listeners.forEach((l) => l());
}

/** Which kind of storage holds the chats: "sqlite", "indexeddb" or "localStorage"; null until read. */
export function storageKind() {
  return storage?.kind ?? null;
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

/**
 * The saved settings as they are now, keys included, read without this page's store: for a page
 * that only borrows them (the desktop app's dictate-anywhere pill), so a change made in another
 * window counts at once and nothing is loaded or written back.
 */
export async function readSavedSettings(): Promise<Settings> {
  let settings = DEFAULT_SETTINGS;
  try {
    const saved = localStorage.getItem(SETTINGS_KEY);
    if (saved) settings = migrate(JSON.parse(saved));
  } catch {}
  const app = keychain();
  if (!app) return settings;
  try {
    const raw = await app.getSecret!(KEYS_SECRET);
    if (!raw) return settings;
    const stored: Keys = { ...noKeys, ...JSON.parse(raw) };
    // As loadKeys: a key still in localStorage wins over the stored one.
    const here = keysOf(settings);
    return withKeys(settings, { apiKey: here.apiKey || stored.apiKey, providers: { ...stored.providers, ...here.providers } });
  } catch {
    return settings;
  }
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
  saveTimer = setTimeout(save, 300);
}

function save() {
  saveTimer = undefined;
  // While the app's keys are loading, what's in localStorage stays as it was.
  const settings = keysAt === "off" ? state.settings : withKeys(state.settings, noKeys);
  try {
    if (keysAt !== "loading") localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch (e) {
    console.warn("Couldn't save settings", e);
  }
  saveKeys();
  saveChats().catch(() => {}); // saveChats says so across the top of the chat
}

/** Saves now anything still waiting: when the page is going away, or what was just sent mustn't
 *  wait (a message that has left its queue). */
export function flushSave() {
  if (saveTimer === undefined) return;
  clearTimeout(saveTimer);
  save();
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
    const dropped = chats.filter((c) => c.private && c.id !== keepId);
    if (!dropped.length) return;
    // While the chat is still here, so its draft is still known to be incognito.
    for (const c of dropped) {
      forgetDraft(c.id);
      forgetQueue(c.id);
    }
    set({ chats: chats.filter((c) => !c.private || c.id === keepId) });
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
    deleteDraft(id);
    deleteQueue(id);
    set({ chats: getState().chats.filter((c) => c.id !== id) });
  },
  /** Puts a deleted chat back where it was in the list (Undo). */
  restoreChat(chat: Chat, index: number) {
    const chats = getState().chats;
    if (chats.some((c) => c.id === chat.id)) return;
    set({ chats: [...chats.slice(0, index), chat, ...chats.slice(index)] });
    restoreDraft(chat.id);
    restoreQueue(chat.id);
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
    clearDraft(projectDraft(id));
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
  async importChats(incoming: Chat[]) {
    await whenReady;
    const before = getState().chats;
    const byId = new Map(before.map((c) => [c.id, c]));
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
    set({ chats: [...byId.values()].sort(byUpdated) });
    try {
      await saveChats();
    } catch {
      set({ chats: before });
      throw new Error(
        "There isn't room in this browser's storage for these chats (pictures take the most). Nothing was imported.",
      );
    }
    return result;
  },
};

export function uid() {
  return crypto.randomUUID();
}
