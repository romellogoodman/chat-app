"use client";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { Bot, ChevronRight, FolderOpen, Folders, Ghost, GitBranch, MoreHorizontal, Pin, PinOff, SlidersHorizontal, SquarePen } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { hasProxy, listModels, preloadStream, streamChat, type ReplySoFar } from "@/lib/client";
import { chatModels } from "@/lib/openai";
import { CANT_OPEN_FOLDER, NO_MODEL } from "@/lib/messages";
import { contextLength, modelLimitsVersion, replyRoom, subscribeModelLimits } from "@/lib/context";
import { cutIndex, messageTokens, promptTokens, sendable, summarize, summaryRoom, summaryText } from "@/lib/compact";
import { openingMessages, settingsForChat } from "@/lib/memory";
import { isLocalAddress } from "@/lib/notices";
import { QUICK_CHAT_GONE, quickReplyRoute } from "@/lib/quick-reply";
import { actions, flushSave, getState, uid, useChatList, useStore } from "@/lib/store";
import { getQueue, removeWaiting, release, type Waiting } from "@/lib/queue";
import { queueRunner, runFailed } from "@/lib/queue-run";
import {
  inferProvider,
  needsModel,
  PRESETS,
  providerInfo,
  type Chat,
  type Message,
} from "@/lib/types";
import { MAX_ATTACHMENTS, toChatMessage, type ChatMessage } from "@/lib/attachments";
import { branchChat, editMessage } from "@/lib/branch";
import {
  clearDraft,
  draftKey,
  getDraft,
  getDraftFiles,
  INCOGNITO_DRAFT,
  insertIntoDraft,
  moveDraft,
  NEW_DRAFT,
  setDraftFiles,
  setShownDraftKey,
  useDraftFiles,
} from "@/lib/drafts";
import { addVersion, hasReply, selectChatVersion } from "@/lib/versions";
import { exportAllChats } from "@/lib/files";
import { historyText } from "@/lib/gen-ui/parts";
import { withWidgetChanges } from "@/lib/gen-ui/bridge";
import { localTranscriber, pickDictation } from "@/lib/transcribe";
import { projectContext } from "@/lib/projects";
import type { RefusedFile } from "@/lib/project-files";
import { GenUIContext, type GenUIActions } from "@/components/gen-ui/context";
import { AttachButton, DraftAttachments, ScreenshotButton, useAttachments } from "./attachments";
import { DraftComposer, type ComposerStatus } from "./composer";
import { FindBar } from "./find-bar";
import { preloadMarkdown, type MessageActions } from "./message";
import { defaultModel, ModelPicker } from "./model-picker";
import { ProjectForm } from "./project-form";
import { ProjectMark } from "./project-mark";
import { ProjectsPage } from "./projects-page";
import { SearchDialog } from "./search-dialog";
import { ContextMeter } from "./context-meter";
import { AgentUIContext, type AgentUI } from "./agent-reply";
import { ChatAgentSwitch, FolderChip, ModeMenu, PreflightLine, usePreflight } from "./agent-controls";
import { ProjectHome } from "./project-home";
import { ReviewPane, UndoDialog } from "./review-pane";
import { NoticeBars, Notes } from "./notices";
import { QueueList } from "./queue-list";
import { closeBlock, TextPanel, useOpenBlock } from "./text-panel";
import { agentsAvailable, listenForAgents, openCard, sendToAgent, setAgentNetwork, setApprovalMode, stopAgentRun, subscribeRuns, workingReplyId } from "@/lib/agent";
import { SettingsPanel, isSection, type SectionId } from "./settings/panel";
import { Sidebar, SidebarToggle } from "./sidebar";
import { Thread } from "./thread";
import { cn } from "@/lib/utils";

// The sidebar's props stay the same while a reply streams, so it skips those renders.
const MemoSidebar = memo(Sidebar);

const crumb =
  "no-drag flex items-center gap-1.5 rounded-md text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50";
const headerButton =
  "no-drag flex size-[30px] items-center justify-center rounded-lg text-faint outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50";

const ANSWER_FIRST = "Answer the card above first, or press Stop.";

const onPhone = () => window.matchMedia("(max-width: 768px)").matches;

type Page = { kind: "projects" } | { kind: "project-form"; id: string | null } | null;

function titleFrom(text: string) {
  const line = text.trim().split("\n")[0];
  return line.length > 48
    ? line.slice(0, 45).trimEnd() + "…"
    : line || "New chat";
}

export function ChatApp() {
  const { chats, projects, settings, loaded, ready, agentStatus } = useStore();
  const chatList = useChatList();
  const [activeId, setActiveId] = useState<string | null>(null);
  // The project a new chat will go into (the new-chat screen of a project).
  const [draftProjectId, setDraftProjectId] = useState<string | null>(null);
  // A new chat in a project with a folder can be an agent chat (desktop).
  const [draftAgent, setDraftAgent] = useState(false);
  // An agent reply whose changes are open in the Review pane, or being undone.
  const [reviewId, setReviewId] = useState<string | null>(null);
  // The next new chat is incognito: kept out of storage and gone once it's left.
  const [incognito, setIncognito] = useState(false);
  const [undoId, setUndoId] = useState<string | null>(null);
  // A Projects page over everything else: the list, or the form for a new project (id null) or
  // an existing one. A project's own page is the new-chat screen of that project (draftProjectId).
  const [page, setPage] = useState<Page>(null);
  // Uploads a new project couldn't take, named on its page once it's made.
  const [refusedOnCreate, setRefusedOnCreate] = useState<{ id: string; refused: RefusedFile[] } | null>(null);
  const clearRefused = useCallback(() => setRefusedOnCreate(null), []);
  const [searchOpen, setSearchOpen] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  // The chat whose oldest messages are being summarized, to make room before its reply.
  const [summarizingId, setSummarizingId] = useState<string | null>(null);
  // Why the draft couldn't be sent (the draft stays in the box), shown with that draft only.
  const [sendProblem, setSendProblem] = useState<{ key: string; text: string } | null>(null);
  const keyRef = useRef(NEW_DRAFT);
  const setSendError = useCallback((text: string | null) => setSendProblem(text ? { key: keyRef.current, text } : null), []);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // Settings, open on one section (?settings=<section>), or closed.
  const [settingsSection, setSettingsSection] = useState<SectionId | null>(null);
  // Settings opened by File › Import Chats…, which asks for the file at once.
  const [importing, setImporting] = useState(false);
  const [proxy, setProxy] = useState(true);
  const abortRef = useRef<AbortController | null>(null);
  const attach = useAttachments();
  const [localVoice, setLocalVoice] = useState<Awaited<ReturnType<typeof localTranscriber>> | null>(null);
  const dictation = pickDictation(settings, localVoice);
  // A file dragged over the conversation: the panel shows where it will land.
  const [dragging, setDragging] = useState(false);
  // Desktop: Edit › Find… (⌘F). The count changes each time, to focus the bar again.
  const [findKey, setFindKey] = useState(0);

  const chat = chats.find((c) => c.id === activeId) ?? null;
  const projectId = chat ? (chat.projectId ?? null) : draftProjectId;
  const project = projects.find((p) => p.id === projectId);
  // Agent chats need the desktop app and a project folder.
  const canAgent = Boolean(project?.folder) && agentsAvailable();
  const isAgent = chat ? Boolean(chat.agent) : draftAgent && canAgent;
  const agentState = chat ? agentStatus[chat.id] : undefined;
  // Also on a project's page, whose Folder panel shows the git status.
  const preflight = usePreflight(project, settings, isAgent || (!chat && Boolean(project)));

  // The draft on screen (src/lib/drafts.ts). Its text is read by the composer alone.
  const key = draftKey({ chatId: chat?.id, projectId: project?.id, incognito });
  const sendError = sendProblem?.key === key ? sendProblem.text : null;
  useEffect(() => {
    setShownDraftKey(page ? null : key);
  }, [key, page]);

  // Attached files stay with their draft. `attach` holds the ones added since it came on screen;
  // the rest wait in the drafts store.
  const waitingFiles = useDraftFiles(key);
  const files = useMemo(
    () => (waitingFiles.length ? [...waitingFiles, ...attach.items].slice(0, MAX_ATTACHMENTS) : attach.items),
    [waitingFiles, attach.items],
  );
  // Which draft the files being read are for: reading can outlast a change of chat.
  const readingFor = useRef(NEW_DRAFT);
  const forThisDraft = () => {
    readingFor.current = keyRef.current;
  };
  // The new chat's incognito button moves what's in the box along with it.
  const toggledIncognito = useRef(false);
  useLayoutEffect(() => {
    const from = keyRef.current;
    keyRef.current = key;
    if (from === key) return;
    if (toggledIncognito.current) {
      toggledIncognito.current = false;
      readingFor.current = key;
      return;
    }
    if (attach.items.length) setDraftFiles(from, [...getDraftFiles(from), ...attach.items]);
    attach.clear();
    if (from === INCOGNITO_DRAFT) clearDraft(INCOGNITO_DRAFT);
    // Only a change of draft does this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const { items: added, clear: clearAttached } = attach;
  useEffect(() => {
    const owner = readingFor.current;
    if (!added.length || owner === keyRef.current) return;
    setDraftFiles(owner, [...getDraftFiles(owner), ...added]);
    clearAttached();
  }, [added, clearAttached]);
  const removeFile = (id: string) => {
    attach.remove(id);
    if (waitingFiles.some((f) => f.id === id)) setDraftFiles(key, waitingFiles.filter((f) => f.id !== id));
  };
  const addFiles = (list: File[]) => {
    forThisDraft();
    void attach.addFiles(list);
  };

  useEffect(() => {
    hasProxy().then(async (proxy) => {
      setProxy(proxy);
      // First run on this machine: find a local server (Ollama, LM Studio, llama.cpp) and a chat model.
      if (!proxy || localStorage.getItem("chat-app:settings")) return;
      for (const preset of PRESETS.filter((p) => p.baseUrl.includes("localhost"))) {
        const found = await listModels({ ...getState().settings, provider: inferProvider(preset.baseUrl), baseUrl: preset.baseUrl }).catch(() => null);
        if (!found?.length) continue;
        const model = chatModels(found)[0] ?? found[0];
        actions.setSettings({ provider: inferProvider(preset.baseUrl), baseUrl: preset.baseUrl, model: model.id });
        return;
      }
    });
    localTranscriber().then(setLocalVoice);
    listenForAgents();
    if (window.matchMedia("(max-width: 768px)").matches) setSidebarOpen(false);
    // Fetch the markdown renderer and the model libraries after the first screen is up, before
    // any chat needs them.
    const preload = () => {
      preloadMarkdown();
      preloadStream();
    };
    if ("requestIdleCallback" in window) requestIdleCallback(preload, { timeout: 2000 });
    else setTimeout(preload, 1000);
  }, []);

  // No model chosen on a server that needs a name (Ollama): use the one it has loaded.
  const unchosen = loaded && needsModel(settings) && !settings.model && providerInfo(settings.provider).local;
  useEffect(() => {
    if (!unchosen) return;
    let live = true;
    const asked = getState().settings;
    void defaultModel(asked).then((model) => {
      const now = getState().settings;
      if (live && model && !now.model && now.provider === asked.provider && now.baseUrl === asked.baseUrl)
        actions.setSettings({ model });
    });
    return () => {
      live = false;
    };
  }, [unchosen, settings.provider, settings.baseUrl]);

  // The model's real context length, where its server reports one: read with the model list when
  // the server or model changes, and for a local server each time the window comes forward (a
  // model loaded again may have another size). Redraws whatever shows the limit.
  useSyncExternalStore(subscribeModelLimits, modelLimitsVersion, () => 0);
  const localServer = providerInfo(settings.provider).local;
  useEffect(() => {
    if (!loaded || settings.provider === "anthropic") return;
    const read = () => void listModels(getState().settings).catch(() => {});
    read();
    if (!localServer) return;
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [loaded, localServer, settings.provider, settings.baseUrl, settings.apiKey, settings.model]);

  // Desktop: replies that finished while no window of ours was focused, shown on the Dock icon.
  // The app clears the badge itself when a window comes forward; the count restarts then too.
  const unseen = useRef(0);
  const noteFinished = useCallback(() => {
    const setBadge = window.chatAppDesktop?.setBadge;
    if (!setBadge || document.hasFocus()) return;
    unseen.current += 1;
    setBadge(String(unseen.current));
  }, []);
  useEffect(() => {
    if (!window.chatAppDesktop?.setBadge) return;
    const seen = () => {
      if (!unseen.current) return;
      unseen.current = 0;
      window.chatAppDesktop?.setBadge?.(null);
    };
    window.addEventListener("focus", seen);
    return () => window.removeEventListener("focus", seen);
  }, []);
  // Light, dark or the system's (Settings › Appearance): the boot script in layout.tsx watches
  // data-theme. On desktop, native menus, dialogs and the window background follow it too.
  const theme = settings.theme ?? "system";
  useEffect(() => {
    if (!loaded) return;
    document.documentElement.dataset.theme = theme;
    window.chatAppDesktop?.setThemeSource?.(theme);
  }, [theme, loaded]);
  // Desktop: while a reply streams, ⌘Q or closing the window asks first.
  useEffect(() => {
    window.chatAppDesktop?.setBusy?.(runningId !== null);
  }, [runningId]);

  // Waiting messages (src/lib/queue-run.ts): the runner says when one goes, this page how.
  const respondRef = useRef<(chatId: string) => Promise<void>>(null);
  const [queue] = useState(() =>
    queueRunner({
      kind: (id) => {
        const c = getState().chats.find((c) => c.id === id);
        if (!c) return null;
        if (!c.agent) return "plain";
        return agentsAvailable() && getState().projects.some((p) => p.id === c.projectId) ? "agent" : null;
      },
      working: (id) => workingReplyId(id) !== undefined,
      deliver: (id, item: Waiting) => {
        const c = getState().chats.find((c) => c.id === id);
        if (!c) return;
        if (c.agent) return void sendToAgent(id, item.text);
        const now = Date.now();
        const message: Message = {
          id: uid(),
          role: "user",
          content: item.text,
          ...(item.attachments && { attachments: item.attachments }),
          createdAt: now,
        };
        actions.upsertChat({ ...c, messages: [...c.messages, message], updatedAt: now });
        void respondRef.current?.(id);
        // It has left its queue: don't leave it waiting on the save's pause too.
        flushSave();
      },
    }),
  );

  // An agent run that ended: its chat's next message goes, or the queue pauses.
  useEffect(() => {
    const isWorking = (c: Chat) => workingReplyId(c.id) !== undefined;
    const working = new Set(getState().chats.filter((c) => c.agent && isWorking(c)).map((c) => c.id));
    return subscribeRuns(() => {
      for (const c of getState().chats) {
        if (!c.agent) continue;
        if (isWorking(c)) working.add(c.id);
        // A tick later: agent.ts is still ending the run, and the next one waits on what it does.
        else if (working.delete(c.id)) queueMicrotask(() => queue.runEnded(c.id, !runFailed(c.messages)));
      }
    });
  }, [queue]);

  /** Streams an assistant reply onto the end of `chatId`'s messages, or (retrying) a new version
   *  of the reply `again`, which is the last of them. */
  const respond = useCallback(async (chatId: string, again?: Message) => {
    const current = getState().chats.find((c) => c.id === chatId);
    if (!current) return;
    // An incognito chat's carry no memory (src/lib/memory.ts).
    const settings = settingsForChat(getState().settings, current.private);
    // What goes to the model: the summary of the oldest messages, if the chat has outgrown the
    // model's context before, and every message after it.
    const before = again ? current.messages.slice(0, -1) : current.messages;
    const visible = sendable(before);
    let history: ChatMessage[] = visible.map((m) => {
      const message = toChatMessage(m);
      if (m.role !== "assistant") return message;
      return { ...message, content: historyText(m, message.content), ...(m.parts && { reply: m }) };
    });
    // What the person changed in this chat's widgets since the last turn, in a few words.
    history = withWidgetChanges(history, before);
    let summary = current.summary;
    let from = summary ? visible.findIndex((m) => m.id === summary!.upTo) + 1 : 0;
    if (!from) summary = undefined;
    const project = getState().projects.find((p) => p.id === current.projectId);

    const fresh = { content: "", createdAt: Date.now(), model: settings.model };
    const reply: Message = again ? addVersion(again, fresh) : { id: uid(), role: "assistant", ...fresh };
    actions.updateChat(chatId, (c) => ({
      ...c,
      messages: again ? c.messages.map((m) => (m.id === again.id ? reply : m)) : [...c.messages, reply],
      updatedAt: Date.now(),
    }));
    const edit = (fn: (m: Message) => Message) =>
      actions.updateChat(chatId, (c) => ({
        ...c,
        messages: c.messages.map((m) => (m.id === reply.id ? fn(m) : m)),
      }));

    // Updates arrive faster than the screen redraws; apply the newest to the store once per frame.
    let pending: ReplySoFar | null = null;
    // Thinking time: from the first reasoning token until the answer starts (or reasoning stops).
    let thinkStart: number | null = null;
    let thinkEnd = 0;
    let thinkMs: number | undefined;
    let seenReasoning = 0;
    let frame: number | null = null;
    const flush = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      if (!pending) return;
      const { content, reasoning, parts } = pending;
      pending = null;
      const ended = thinkMs === undefined && thinkStart !== null && content;
      if (ended) thinkMs = thinkEnd - thinkStart!;
      edit((m) => ({
        ...m,
        content,
        ...(reasoning && { reasoning }),
        ...(parts && { parts }),
        ...(ended && { reasoningMs: thinkMs }),
      }));
    };
    const finishThinking = () => {
      if (thinkMs !== undefined || thinkStart === null) return;
      thinkMs = thinkEnd - thinkStart;
      edit((m) => ({ ...m, reasoningMs: thinkMs }));
    };

    let stopped = false;
    let failed = false;
    queue.replyStarted(chatId);
    const controller = new AbortController();
    abortRef.current = controller;
    setRunningId(chatId);
    try {
      if (needsModel(settings) && !settings.model)
        throw new Error(NO_MODEL);
      const context = contextLength(settings);
      const summaryMessage = () => ({ role: "system", content: summaryText(summary!.text) });
      // The conversation as the project's budget counts it (src/lib/projects.ts).
      const counted = () => [...(summary ? [summaryMessage()] : []), ...history.slice(from)];
      // The project's instructions, and its files as far as the context allows (src/lib/context.ts).
      const plan = () => (project ? projectContext(project, settings, counted()).catch(() => null) : null);
      let planned = await plan();
      // The project's share is what it would send with the whole context to itself, so a long
      // chat gets summarized before it pushes pinned files out.
      const squeezed = planned?.items.some((i) => i.pinned && i.status !== "sent");
      const projectTokens =
        (squeezed && project ? await projectContext(project, settings, []).catch(() => null) : planned)?.tokens ?? 0;
      // Room for the conversation: what the prompts, the project and the reply leave, and never
      // less than a quarter of the context.
      const room = Math.max(
        Math.floor(context / 4),
        context - promptTokens(settings) - projectTokens - replyRoom(context),
      );
      const tokens = history.map(messageTokens);
      const used = tokens.slice(from).reduce((n, t) => n + t, summary ? messageTokens(summaryMessage()) : 0);
      const cut = used > room ? cutIndex(history, tokens, from, room) : from;
      if (cut > from) {
        // Near full: the same model summarizes the oldest messages. If that fails the message
        // goes as it would have, whole conversation and all.
        setSummarizingId(chatId);
        try {
          const text = await summarize({
            settings,
            previous: summary?.text,
            old: history.slice(from, cut),
            maxTokens: summaryRoom(room),
            context,
            signal: controller.signal,
          });
          summary = { text, upTo: visible[cut - 1].id, at: Date.now() };
          from = cut;
          const made = summary;
          actions.updateChat(chatId, (c) => ({ ...c, summary: made }));
          planned = await plan();
        } catch (e) {
          if ((e as Error).name === "AbortError" || controller.signal.aborted) throw e;
        } finally {
          setSummarizingId(null);
        }
      }
      // In order: the global system prompt, the memory, the project, the summary, then the recent
      // messages.
      const sent: ChatMessage[] = [
        ...openingMessages(settings),
        ...(planned?.text ? [{ role: "system", content: planned.text }] : []),
        ...(summary ? [summaryMessage()] : []),
        ...history.slice(from),
      ];
      await streamChat(
        settings,
        sent,
        (reply) => {
          if (reply.reasoning.length > seenReasoning) {
            seenReasoning = reply.reasoning.length;
            thinkEnd = Date.now();
            thinkStart ??= thinkEnd;
          }
          pending = reply;
          frame ??= requestAnimationFrame(flush);
        },
        controller.signal,
      );
      flush();
      finishThinking();
    } catch (e) {
      flush();
      finishThinking();
      if ((e as Error).name === "AbortError") stopped = true;
      else {
        failed = true;
        edit((m) => ({ ...m, error: (e as Error).message }));
      }
    } finally {
      abortRef.current = null;
      setRunningId(null);
      // A retry that brought nothing back leaves the good answer showing.
      const made = getState().chats.find((c) => c.id === chatId)?.messages.find((m) => m.id === reply.id);
      if (again && hasReply(again) && made && !hasReply(made)) {
        actions.updateChat(chatId, (c) => ({ ...c, messages: c.messages.map((m) => (m.id === again.id ? again : m)) }));
        if (!stopped) {
          const why = (made.error ?? "The model sent nothing back.").split(/\s(?:The server said|Details): /)[0];
          setSendProblem({ key: chatId, text: `Retry didn't work, so the last reply is still here. ${why}` });
        }
      }
      if (!stopped) {
        noteFinished();
        actions.noteReply(chatId);
      }
      // Last: this may start the next reply.
      queue.replyEnded(chatId, !failed && !controller.signal.aborted);
    }
  }, [noteFinished, queue]);
  useEffect(() => {
    respondRef.current = respond;
  }, [respond]);

  /** Adds a user message to the open chat (or a new one) and asks for a reply. */
  const submit = (text: string, attachments: Message["attachments"] = []) => {
    const now = Date.now();
    const message: Message = {
      id: uid(),
      role: "user",
      content: text,
      ...(attachments.length && { attachments }),
      createdAt: now,
    };
    let id = activeId;
    // The person sending is what un-pauses waiting messages.
    if (chat) release(chat.id);
    const agentChat = chat ? Boolean(chat.agent) : isAgent && Boolean(project);
    if (agentChat) {
      // Agent chats add their own messages (the user's, then the run).
      if (!chat) {
        const created: Chat = {
          id: uid(),
          title: titleFrom(text),
          messages: [],
          createdAt: now,
          updatedAt: now,
          projectId: project!.id,
          agent: { mode: project!.approvalMode ?? settings.approvalMode ?? "ask", ...(project!.agentNetwork && { network: true }) },
        };
        actions.upsertChat(created);
        id = created.id;
        setActiveId(id);
      }
      void sendToAgent(id!, text);
      return;
    }
    if (!chat) {
      const created: Chat = {
        id: uid(),
        title: titleFrom(text || attachments.map((a) => a.name).join(", ")),
        messages: [message],
        createdAt: now,
        updatedAt: now,
        ...(draftProjectId && projects.some((p) => p.id === draftProjectId)
          ? { projectId: draftProjectId }
          : incognito && { private: true }),
      };
      setIncognito(false);
      actions.upsertChat(created);
      id = created.id;
      setActiveId(id);
    } else {
      // From the store: the rendered copy can be a frame behind a reply that just ended.
      const current = getState().chats.find((c) => c.id === chat.id) ?? chat;
      actions.upsertChat({
        ...current,
        messages: [...current.messages, message],
        updatedAt: now,
      });
    }
    respond(id!);
  };

  /** An approval is open: only its buttons (or Stop) go on. A question gives way to a message. */
  const mustAnswer = () => agentState === "waiting" && openCard(chat?.messages ?? [])?.kind === "approval";

  /** Sends the draft; or `words` (quick entry's), leaving the draft as it is. */
  const send = (words?: string) => {
    const text = (words ?? getDraft(key)).trim();
    const attachments = words === undefined ? files : [];
    const refused = (why: string | null) => {
      // Quick entry's words were never in the box: put them there.
      if (words !== undefined) insertIntoDraft(key, words);
      if (why) setSendError(why);
      return false;
    };
    const sent = () => {
      setSendError(null);
      if (words !== undefined) return;
      clearDraft(key);
      attach.clear();
    };
    if (isAgent) {
      if (!text) return false;
      if (mustAnswer()) return refused(ANSWER_FIRST);
      sent();
      if (chat && queue.mustWait(chat.id)) queue.add(chat.id, { text });
      else submit(text);
      return true;
    }
    if (!text && !attachments.length) return false;
    if (needsModel(settings) && !settings.model) return refused(NO_MODEL);
    if (chat && queue.mustWait(chat.id)) {
      sent();
      queue.add(chat.id, { text, attachments });
      return true;
    }
    if (queue.running) {
      // Quick entry's words wait in a chat of their own; typed ones stay in the box.
      if (words === undefined) return refused(null);
      const now = Date.now();
      const created: Chat = { id: uid(), title: titleFrom(text), messages: [], createdAt: now, updatedAt: now };
      actions.upsertChat(created);
      setActiveId(created.id);
      setSendError(null);
      queue.add(created.id, { text });
      return true;
    }
    sent();
    submit(text, attachments);
    return true;
  };

  /** Option+Enter and "Send when done": to an agent at work, after its run rather than into it. */
  const sendLater = () => {
    const text = getDraft(key).trim();
    if (!chat || !text || workingReplyId(chat.id) === undefined) return void send();
    setSendError(null);
    clearDraft(key);
    attach.clear();
    queue.add(chat.id, { text });
  };

  // The waiting list's buttons. The same functions across renders, so a streamed token doesn't
  // redraw the list.
  const editWaiting = (itemId: string) => {
    const item = chat && getQueue(chat.id).items.find((i) => i.id === itemId);
    if (!item) return;
    const added = item.attachments ?? [];
    if (added.length && files.length + added.length > MAX_ATTACHMENTS)
      return attach.setError(`A message takes ${MAX_ATTACHMENTS} files. Remove some from the box, then press Edit again.`);
    removeWaiting(chat.id, itemId);
    if (item.text) insertIntoDraft(key, item.text);
    if (added.length) setDraftFiles(key, [...getDraftFiles(key), ...added]);
    attach.setError(item.lost?.length ? `Attach ${item.lost.join(", ")} again.` : null);
    document.querySelector<HTMLTextAreaElement>("main textarea[name=message]")?.focus();
  };
  const sendWaitingNow = (itemId: string) => {
    if (!chat) return;
    if (mustAnswer()) return setSendError(ANSWER_FIRST);
    if (!chat.agent && needsModel(settings) && !settings.model) return setSendError(NO_MODEL);
    setSendError(null);
    if (queue.sendNow(chat.id, itemId) === "abort") abortRef.current?.abort();
  };
  const queueRef = useRef({ edit: editWaiting, sendNow: sendWaitingNow });
  useEffect(() => {
    queueRef.current = { edit: editWaiting, sendNow: sendWaitingNow };
  });
  const onEditWaiting = useCallback((id: string) => queueRef.current.edit(id), []);
  const onSendWaiting = useCallback((id: string) => queueRef.current.sendNow(id), []);

  // What widgets in a reply can do: send a pick as the next message (the draft stays as it is)
  // and save their own state on their message.
  const submitRef = useRef(submit);
  useEffect(() => {
    submitRef.current = submit;
  });
  const genUI = useMemo<GenUIActions>(
    () => ({
      canSend: runningId === null,
      send: (text) => {
        if (!queue.running) submitRef.current(text);
      },
      setWidgetState: (messageId, key, value) =>
        actions.updateChat(activeId ?? "", (c) => ({
          ...c,
          messages: c.messages.map((m) =>
            m.id === messageId ? { ...m, widgetState: { ...m.widgetState, [key]: value } } : m,
          ),
        })),
    }),
    [runningId, activeId, queue],
  );

  // Whether the next change of address adds a history entry (see newChat below).
  const navRef = useRef<"push" | "replace" | "pop">("replace");

  // Stable across streamed tokens (it reads the chat from the store), so MessageView's memo holds.
  const chatId = chat?.id;
  const retry = useCallback(() => {
    const current = getState().chats.find((c) => c.id === chatId);
    if (!current || queue.running) return;
    const last = current.messages.at(-1);
    if (last?.role !== "assistant") return;
    // The open long block belongs to the version on screen: put it away (and save it) first.
    flushSync(closeBlock);
    setSendProblem(null);
    respond(current.id, getState().chats.find((c) => c.id === current.id)?.messages.at(-1));
  }, [chatId, respond, queue]);

  // Edit, branch and versions (plain chats). The same object while a reply streams, so no
  // message redraws for it; each one reads the chat from the store when it's used.
  const isPrivate = Boolean(chat?.private);
  const messageActions = useMemo<MessageActions>(() => {
    const here = () => getState().chats.find((c) => c.id === chatId);
    const busy = () => queue.running === chatId;
    const titles = () => getState().chats.map((c) => c.title);
    const open = (id: string) => {
      navRef.current = "push";
      setActiveId(id);
    };
    return {
      incognito: isPrivate,
      edit: (messageId, text) => {
        const current = here();
        const { settings } = getState();
        if (!current) return null;
        if (queue.running) return "Wait for the reply to finish, then save.";
        if (needsModel(settings) && !settings.model) return NO_MODEL;
        const made = editMessage(current, messageId, text, { now: Date.now(), uid, titles: titles() });
        if (!made) return null;
        flushSync(closeBlock);
        actions.upsertChat(made.chat);
        if (made.branched) open(made.chat.id);
        void respond(made.chat.id);
        return null;
      },
      branch: (messageId) => {
        const current = here();
        const made = current && !busy() && branchChat(current, messageId, { now: Date.now(), uid, titles: titles() });
        if (!made) return;
        actions.upsertChat(made);
        open(made.id);
      },
      showVersion: (messageId, index) => {
        if (busy()) return;
        flushSync(closeBlock);
        actions.updateChat(chatId ?? "", (c) => selectChatVersion(c, messageId, index));
      },
    };
  }, [chatId, isPrivate, respond, queue]);

  const stop = () => {
    if (queue.running) queue.stopping(queue.running);
    abortRef.current?.abort();
  };
  // Stopping an agent hands back what it never read: that goes in its chat's box, whichever chat
  // is on screen by then.
  const stopAgent = (id: string) => {
    queue.stopping(id);
    void stopAgentRun(id).then((unread) => {
      if (unread.length && getState().chats.some((c) => c.id === id)) insertIntoDraft(id, unread.join("\n\n"));
    });
  };
  // Leaving an incognito chat forgets it, and stops its reply if one is still coming.
  useEffect(() => {
    const { chats: all } = getState();
    const leaving = all.filter((c) => c.private && c.id !== activeId);
    if (!leaving.length) return;
    if (leaving.some((c) => c.id === runningId)) abortRef.current?.abort();
    actions.dropPrivateChats(activeId);
    // Only leaving does this: a reply starting or ending in the chat on screen changes nothing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  // Opening a page (not sending, not streaming) adds a history entry, so Back and Forward (and
  // ⌘[ / ⌘] on desktop) step through Projects, a project, its form and chats. Set just before the
  // state changes; the address effect below reads it once.
  const newChat = useCallback(() => {
    navRef.current = "push";
    setPage(null);
    setActiveId(null);
    setDraftProjectId(null);
    setDraftAgent(false);
    setIncognito(false);
    if (onPhone()) setSidebarOpen(false);
  }, []);
  const newChatIn = useCallback((projectId: string) => {
    navRef.current = "push";
    setPage(null);
    setActiveId(null);
    setDraftProjectId(projectId);
    if (onPhone()) setSidebarOpen(false);
  }, []);
  const openProjects = useCallback(() => {
    navRef.current = "push";
    setPage({ kind: "projects" });
    setActiveId(null);
    if (onPhone()) setSidebarOpen(false);
  }, []);
  const newProject = useCallback(() => {
    navRef.current = "push";
    setPage({ kind: "project-form", id: null });
    setActiveId(null);
    if (onPhone()) setSidebarOpen(false);
  }, []);
  const editProject = useCallback((id: string) => {
    navRef.current = "push";
    setPage({ kind: "project-form", id });
    setActiveId(null);
    if (onPhone()) setSidebarOpen(false);
  }, []);
  const openSearch = useCallback(() => setSearchOpen(true), []);
  const selectChat = useCallback((id: string) => {
    actions.setUnread(id, false);
    navRef.current = "push";
    setPage(null);
    setActiveId(id);
    if (onPhone()) setSidebarOpen(false);
  }, []);
  const openSettings = useCallback((section: SectionId = "model") => {
    navRef.current = "push";
    setSettingsSection(section);
  }, []);
  // The sidebar's Settings row: a stable function, so the memoized sidebar skips the renders
  // that every keystroke and streamed frame cause here.
  const openSidebarSettings = useCallback(() => openSettings(), [openSettings]);
  const showSection = useCallback((section: SectionId) => setSettingsSection(section), []);
  const closeSettings = useCallback(() => {
    setSettingsSection(null);
    setImporting(false);
  }, []);
  const toggleSidebar = useCallback(() => setSidebarOpen((o) => !o), []);

  // ⌘⇧O starts a new chat (⌘N too in the desktop app, from its menu); ⌘B toggles the sidebar; ⌘, opens settings; ⌘K searches chats.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((o) => !o);
      } else if (mod && e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        newChat();
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebarOpen((o) => !o);
      } else if (mod && e.key === ",") {
        e.preventDefault();
        openSettings();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newChat, openSettings]);

  // The desktop app's menu. Listening means the app sends every menu command here (rather than
  // the shortcuts above), so this handles them all.
  // The provider's name when its server is out on the internet: what "You're offline" names.
  const remoteName = isLocalAddress(settings.baseUrl)
    ? null
    : settings.provider === "custom"
      ? "The model server"
      : providerInfo(settings.provider).name;
  const activeRef = useRef(activeId);
  useEffect(() => {
    activeRef.current = activeId;
  }, [activeId]);
  // Opening a chat, or coming back to the window with it open, reads it.
  useEffect(() => {
    actions.setViewing(activeId);
    if (activeId) actions.setUnread(activeId, false);
    const seen = () => activeId && actions.setUnread(activeId, false);
    window.addEventListener("focus", seen);
    return () => window.removeEventListener("focus", seen);
  }, [activeId]);
  useEffect(() => {
    return window.chatAppDesktop?.onMenuAction?.((action) => {
      if (action === "new-chat") newChat();
      else if (action === "settings") openSettings();
      else if (action === "toggle-sidebar") setSidebarOpen((o) => !o);
      else if (action === "find") setFindKey((k) => k + 1);
      else if (action === "search") setSearchOpen((o) => !o);
      else if (action === "open-chat-window")
        window.chatAppDesktop?.openWindow?.(activeRef.current ?? undefined);
      else if (action === "export-chats")
        exportAllChats().catch((e) => console.error("Export failed", e));
      else if (action === "import-chats") {
        setImporting(true);
        openSettings("chats");
      }
    });
  }, [newChat, openSettings]);

  // Desktop: a prompt link (chat://new?prompt=…&model=…) adds to a new chat's draft and picks its
  // model. It's never sent for you; words from quick entry (⌥Space) are, once the new chat is on
  // screen (the next render), and leave its draft alone.
  const sendRef = useRef(send);
  useEffect(() => {
    sendRef.current = send;
  });
  const sendQueued = useRef<string | null>(null);
  const [sendTick, setSendTick] = useState(0);
  useEffect(() => {
    const words = sendQueued.current;
    if (words === null) return;
    sendQueued.current = null;
    sendRef.current(words);
  }, [sendTick]);
  useEffect(() => {
    return window.chatAppDesktop?.onOpenPrompt?.(({ prompt, model, send }) => {
      newChat();
      setSendError(null);
      if (model) actions.setSettings({ model });
      if (send) {
        sendQueued.current = prompt;
        setSendTick((t) => t + 1);
      } else if (prompt) insertIntoDraft(NEW_DRAFT, prompt);
    });
  }, [newChat, setSendError]);

  // Desktop: words quick entry sends to a chat that already exists. Listening waits until the
  // chats are read, and the app holds the words until then.
  const quickReplyRef = useRef<(p: { chatId: string; text: string }) => void>(null);
  useEffect(() => {
    quickReplyRef.current = ({ chatId, text }) => {
      const { settings, chats } = getState();
      const target = chats.find((c) => c.id === chatId);
      const route = quickReplyRoute(target, {
        hasModel: !needsModel(settings) || Boolean(settings.model),
        mustWait: Boolean(target) && queue.mustWait(chatId),
      });
      if (route === "gone") {
        newChat();
        insertIntoDraft(NEW_DRAFT, text);
        setSendProblem({ key: NEW_DRAFT, text: QUICK_CHAT_GONE });
        return;
      }
      selectChat(chatId);
      if (route === "no-model") {
        insertIntoDraft(chatId, text);
        setSendProblem({ key: chatId, text: NO_MODEL });
      } else if (route === "queue") queue.add(chatId, { text });
      else {
        // The person sending is what un-pauses waiting messages.
        release(chatId);
        const now = Date.now();
        const message: Message = { id: uid(), role: "user", content: text, createdAt: now };
        actions.upsertChat({ ...target!, messages: [...target!.messages, message], updatedAt: now });
        void respondRef.current?.(chatId);
      }
    };
  });
  useEffect(() => {
    if (!ready) return;
    return window.chatAppDesktop?.onQuickReply?.((p) => quickReplyRef.current?.(p));
  }, [ready]);

  // Desktop: files and folders from Finder's Send to Chat, the Dock icon or Open With go into a
  // new chat's draft.
  const { addPicked } = attach;
  useEffect(() => {
    return window.chatAppDesktop?.onOpenFiles?.((picks) => {
      newChat();
      readingFor.current = NEW_DRAFT;
      void addPicked(picks);
    });
  }, [newChat, addPicked]);

  // Desktop: a screenshot taken with the app's ⌘⇧2 lands in the draft.
  const { addScreenshot } = attach;
  useEffect(() => {
    return window.chatAppDesktop?.onScreenshot?.((dataUrl) => {
      forThisDraft();
      void addScreenshot(dataUrl);
    });
  }, [addScreenshot]);

  // Every view has an address (web and desktop): ?chat=<id>, ?projects (the list), ?projects=new,
  // ?project=<id> (a project's page) and ?project=<id>&edit; none is a new chat. Opening the app
  // reads it (a desktop window opened for one chat comes with ?chat=<id>), Back and Forward read
  // it again, and the address follows the view: a new entry when a page is opened, the same entry
  // otherwise (a new chat's first send, a deleted chat).
  useEffect(() => {
    // Chats and projects come from the database a moment after the page opens; the address can
    // only be read once they're here.
    if (!ready) return;
    const show = (search: string) => {
      const params = new URLSearchParams(search);
      const { chats, projects } = getState();
      const chatId = params.get("chat");
      const id = params.get("project");
      const known = id && projects.some((p) => p.id === id);
      setActiveId(chatId && chats.some((c) => c.id === chatId) ? chatId : null);
      setPage(
        known && params.has("edit")
          ? { kind: "project-form", id }
          : params.get("projects") === "new"
            ? { kind: "project-form", id: null }
            : params.has("projects")
              ? { kind: "projects" }
              : null,
      );
      setDraftProjectId(known ? id : null);
      const section = params.get("settings");
      setSettingsSection(params.has("settings") ? (isSection(section) ? section : "model") : null);
    };
    show(window.location.search);
    navRef.current = "replace";
    const onPop = () => {
      navRef.current = "pop";
      show(window.location.search);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [ready]);
  const address = chat
    ? chat.private ? "" : `chat=${chat.id}`
    : page?.kind === "projects"
      ? "projects"
      : page?.kind === "project-form"
        ? page.id ? `project=${page.id}&edit` : "projects=new"
        : project
          ? `project=${project.id}`
          : "";
  const fullAddress = settingsSection
    ? `${address}${address ? "&" : ""}settings${settingsSection === "model" ? "" : `=${settingsSection}`}`
    : address;
  useEffect(() => {
    // Before the store is read, no chat is known yet: leave the address as it was opened.
    if (!ready) return;
    const mode = navRef.current;
    navRef.current = "replace";
    if (mode === "pop") return;
    const url = new URL(window.location.href);
    for (const k of ["chat", "projects", "project", "edit", "settings"]) url.searchParams.delete(k);
    for (const [k, v] of new URLSearchParams(fullAddress)) url.searchParams.set(k, v);
    const next = url.toString().replace(/=(?=&|$)/g, "");
    if (next === window.location.href) return;
    if (mode === "push") history.pushState(null, "", next);
    else history.replaceState(history.state, "", next);
  }, [fullAddress, ready]);
  // A page opened that was already showing (New chat on a new chat) adds no entry; don't let its
  // push (or a Back that changed nothing) wait for the next change of address.
  useEffect(() => {
    navRef.current = "replace";
  });
  const onProjectsPage = page !== null || (!chat && Boolean(project));
  const formProject = page?.kind === "project-form" && page.id ? projects.find((p) => p.id === page.id) ?? null : null;

  const last = chat?.messages.at(-1);
  const status: ComposerStatus = agentState
    ? "streaming"
    : runningId !== null && runningId === chat?.id
      ? last?.content || last?.reasoning
        ? "streaming"
        : "submitted"
      : runningId !== null
        ? "streaming"
        : sendError || last?.error
          ? "error"
          : "ready";

  const reviewMessage = reviewId ? chat?.messages.find((m) => m.id === reviewId) : undefined;
  // The right side holds one thing: a long block's text, or an agent run's changes.
  const openBlock = useOpenBlock();
  const blockMessage = openBlock ? chat?.messages.find((m) => m.id === openBlock.messageId) : undefined;
  const review = (id: string | null) => {
    if (id) closeBlock();
    setReviewId(id);
  };
  const reviewRef = useRef(review);
  useEffect(() => {
    reviewRef.current = review;
  });
  useEffect(() => closeBlock, [chat?.id]);
  const agentUI = useMemo<AgentUI | null>(
    () =>
      chat?.agent
        ? {
            chatId: chat.id,
            projectId: chat.projectId,
            folder: project?.folder,
            mode: chat.agent.mode,
            allowed: chat.agent.allowed ?? [],
            network: chat.agent.network === true,
            onReview: (id: string) => reviewRef.current(id),
            onUndo: setUndoId,
            onNotice: setSendError,
          }
        : null,
    [chat?.id, chat?.agent, chat?.projectId, project?.folder, setSendError],
  );

  // The app's own controls stay out of the agent bridge's sight (src/lib/gen-ui/bridge.ts).
  const composer = (
    <div className="contents" data-agent-hidden>
      {chat && (
        <QueueList
          key={chat.id}
          chatId={chat.id}
          agent={Boolean(chat.agent)}
          busy={agentState || runningId === chat.id ? "here" : runningId !== null && !chat.agent ? "elsewhere" : null}
          onEdit={onEditWaiting}
          onSendNow={onSendWaiting}
        />
      )}
      <DraftComposer
        draftKey={key}
        onType={sendError ? () => setSendError(null) : undefined}
        onSend={() => send()}
        onStop={() => (chat?.agent ? stopAgent(chat.id) : stop())}
        status={status}
        whileRunning={isAgent ? "steer" : chat ? "queue" : undefined}
        onLater={isAgent && chat ? sendLater : undefined}
        trailing={
          // Agent chats keep their own context (pi compacts it); a new chat without a project has
          // nothing to measure yet.
          !isAgent && (project || chat) ? (
            <ContextMeter project={project} settings={settingsForChat(settings, chat?.private ?? (incognito && !project))} messages={chat?.messages ?? []} summary={chat?.summary} onOpenSettings={() => openSettings()} />
          ) : undefined
        }
        placeholder={
          agentState
            ? "Or tell it what to do instead"
            : chat
              ? "Reply…"
              : project
                ? isAgent
                  ? `Ask an agent to work in ${project.name}`
                  : `New chat in ${project.name}`
                : "Write a message"
        }
        attachments={
          <DraftAttachments items={files} onRemove={removeFile} />
        }
        hasAttachments={files.length > 0}
        dictation={dictation}
        onNotice={attach.setError}
        onPaste={(e) => {
          const pasted = [...e.clipboardData.files];
          if (!pasted.length) return;
          e.preventDefault();
          addFiles(pasted);
        }}
        controls={
          isAgent && project ? (
            <>
              <FolderChip project={project} onError={setSendError} />
              <ModelPicker settings={settings} onOpenSettings={() => openSettings()} />
              <ModeMenu
                mode={chat?.agent?.mode ?? project.approvalMode ?? settings.approvalMode ?? "ask"}
                onChange={(mode) =>
                  chat ? setApprovalMode(chat.id, mode) : actions.updateProject(project.id, (p) => ({ ...p, approvalMode: mode }))
                }
                network={chat ? chat.agent?.network === true : project.agentNetwork === true}
                onNetworkChange={(network) =>
                  chat ? setAgentNetwork(chat.id, network) : actions.updateProject(project.id, (p) => ({ ...p, agentNetwork: network }))
                }
              />
              {!chat && <ChatAgentSwitch agent onChange={setDraftAgent} />}
            </>
          ) : (
            <>
              <AttachButton
                onFiles={addFiles}
                onPickDesktop={() => {
                  forThisDraft();
                  void attach.pickDesktop();
                }}
              />
              <ScreenshotButton
                onShot={(shot) => {
                  forThisDraft();
                  void attach.addScreenshot(shot);
                }}
                onError={attach.setError}
              />
              <ModelPicker settings={settings} onOpenSettings={() => openSettings()} />
              {!chat && canAgent && <ChatAgentSwitch agent={false} onChange={setDraftAgent} />}
            </>
          )
        }
      />
      {isAgent && !chat && <PreflightLine preflight={preflight} settings={settings} />}
      {/* In a chat and on a project's page; the start screen already says this under the box. */}
      {sendError && (chat || project) && (
        <p role="alert" className="mt-2 px-1 text-sm text-destructive">
          {sendError}
        </p>
      )}
      {attach.error && (
        <p role="alert" className="mt-2 px-1 text-sm text-destructive">
          {attach.error}
        </p>
      )}
    </div>
  );

  return (
    // "A": a full-height sidebar one grey step below the page, no lines between them; the page is
    // the thread, under a quiet title row, and the composer is the one raised card on it.
    <div className="flex h-dvh overflow-hidden bg-background text-foreground">
      {sidebarOpen && (
        <>
          <div
            className="fixed inset-0 z-30 bg-black/30 md:hidden"
            onClick={() => setSidebarOpen(false)}
          />
          <div className="fixed inset-y-0 left-0 z-40 md:static" data-agent-hidden>
            <MemoSidebar
              chats={chatList}
              projects={projects}
              activeId={activeId}
              activeProjectId={page ? null : projectId}
              onProjectsPage={onProjectsPage}
              onSelect={selectChat}
              onSettings={openSidebarSettings}
              onNewChat={newChat}
              onSearch={openSearch}
              onProjects={openProjects}
              onNewProject={newProject}
              onOpenProject={newChatIn}
              onNewChatIn={newChatIn}
              onEditProject={editProject}
              onToggle={toggleSidebar}
              agentStatus={agentStatus}
            />
          </div>
        </>
      )}

      <main
        className="relative flex min-w-0 flex-1 flex-col overflow-hidden"
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
          if (!dragging) setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null))
            setDragging(false);
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(false);
          forThisDraft();
          void attach.addDrop(e.dataTransfer);
        }}
      >
        {/* The title row. With the sidebar closed it also holds the toggle and New chat, and on
            the desktop app leaves room for the traffic lights. */}
        <header
          className={cn(
            "drag flex h-[52px] shrink-0 items-center gap-0.5 pr-3",
            sidebarOpen ? "pl-5" : "desktop-inset pl-2.5",
          )}
        >
          {!sidebarOpen && (
            <>
              <SidebarToggle onClick={toggleSidebar} />
              <button
                onClick={newChat}
                aria-label="New chat"
                className="no-drag mr-1.5 flex size-[30px] items-center justify-center rounded-lg text-faint outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <SquarePen className="size-[17px]" />
              </button>
            </>
          )}
          {page?.kind === "projects" ? null : page || (!chat && project) ? (
            // A Projects page: "Projects › …".
            <nav aria-label="Breadcrumb" className="flex min-w-0 items-center text-sm">
              <button onClick={openProjects} className={crumb}>
                <Folders className="size-[15px] shrink-0 text-faint" /> Projects
              </button>
              {(
                <>
                  <ChevronRight className="mx-1 size-3.5 shrink-0 text-faint" />
                  {page?.kind === "project-form" && formProject && (
                    <>
                      <button onClick={() => newChatIn(formProject.id)} className={cn(crumb, "min-w-0")}>
                        <span className="truncate">{formProject.name}</span>
                      </button>
                      <ChevronRight className="mx-1 size-3.5 shrink-0 text-faint" />
                    </>
                  )}
                  <span className="truncate font-medium">
                    {page?.kind === "project-form" ? (formProject ? "Edit" : "New project") : project?.name}
                  </span>
                </>
              )}
            </nav>
          ) : (
            project && (
              <>
                <button onClick={() => newChatIn(project.id)} className={cn(crumb, "min-w-0")}>
                  <ProjectMark project={project} size="sm" />
                  <span className="truncate">{project.name}</span>
                </button>
                {chat && <ChevronRight className="mx-1 size-3.5 shrink-0 text-faint" />}
              </>
            )
          )}
          {!page && <span className="truncate text-sm font-medium">{chat?.title ?? ""}</span>}
          {chat?.agent && (
            <span className="ml-2 flex h-[22px] shrink-0 items-center gap-1 rounded-full bg-muted px-2 text-xs font-medium text-muted-foreground">
              <Bot className="size-3.5" /> Agent
            </span>
          )}
          {(chat?.private || (incognito && !chat && !page && !project)) && (
            <span className="ml-2 flex h-[22px] shrink-0 items-center gap-1 rounded-full bg-muted px-2 text-xs font-medium text-muted-foreground">
              <Ghost className="size-3.5" /> Incognito
            </span>
          )}
          {agentState === "waiting" && (
            <span className="ml-1.5 flex h-[22px] shrink-0 items-center gap-1.5 rounded-full bg-amber-500/12 px-2 text-xs font-medium text-amber-700 dark:text-amber-300">
              <span className="size-1.5 rounded-full bg-amber-500" /> Waiting for you
            </span>
          )}
          <span className="flex-1" />
          {!page && !chat && !project && (
            <button
              onClick={() => {
                toggledIncognito.current = true;
                moveDraft(incognito ? INCOGNITO_DRAFT : NEW_DRAFT, incognito ? NEW_DRAFT : INCOGNITO_DRAFT);
                setIncognito(!incognito);
              }}
              aria-label="Incognito chat"
              aria-pressed={incognito}
              title={incognito ? "Incognito is on: this chat won't be saved" : "Incognito chat: not saved"}
              className={cn(headerButton, "aria-pressed:bg-foreground/6 aria-pressed:text-foreground")}
            >
              <Ghost className="size-[17px]" />
            </button>
          )}
          {!page && !chat && project && (
            <>
              <button
                onClick={() => actions.pinProject(project.id, !project.pinnedAt)}
                aria-label={project.pinnedAt ? "Unpin project" : "Pin project"}
                aria-pressed={Boolean(project.pinnedAt)}
                title={project.pinnedAt ? "Unpin" : "Pin to the sidebar"}
                className={cn(headerButton, "aria-pressed:text-foreground")}
              >
                <Pin className={cn("size-[17px]", project.pinnedAt && "fill-current")} />
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger aria-label="Project options" className={headerButton}>
                  <MoreHorizontal className="size-[17px]" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-auto whitespace-nowrap">
                  <DropdownMenuItem onClick={() => editProject(project.id)}>
                    <SlidersHorizontal className="size-4" /> Edit project
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => actions.pinProject(project.id, !project.pinnedAt)}>
                    {project.pinnedAt ? <PinOff className="size-4" /> : <Pin className="size-4" />}
                    {project.pinnedAt ? "Unpin" : "Pin to the sidebar"}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}
          {chat?.agent && project?.folder && (
            <>
              {preflight?.git.repo && preflight.git.branch && (
                <span className="mr-2 flex items-center gap-1 text-xs text-muted-foreground">
                  <GitBranch className="size-3.5" /> {preflight.git.branch}
                </span>
              )}
              <button
                onClick={() => void window.chatAppDesktop?.openProjectFolder?.(project.id).catch(() => setSendError(CANT_OPEN_FOLDER))}
                aria-label="Open the folder in Finder"
                title={project.folder}
                className="no-drag flex size-[30px] items-center justify-center rounded-lg text-faint outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <FolderOpen className="size-[17px]" />
              </button>
            </>
          )}
        </header>
        <NoticeBars remote={remoteName} />
        <Notes />

        {findKey > 0 && (
          <FindBar
            focusKey={findKey}
            onClose={() => {
              setFindKey(0);
              document.querySelector<HTMLTextAreaElement>("main textarea[name=message]")?.focus();
            }}
          />
        )}
        {dragging && (
          <div className="pointer-events-none absolute inset-3 top-[52px] z-20 flex items-center justify-center rounded-2xl border border-dashed border-foreground/20 bg-background/85 text-sm text-muted-foreground">
            Drop to attach
          </div>
        )}
        {/* No chat is open on first render, so the server can paint the start screen; only the
            server hint waits for stored settings. */}
        {page?.kind === "projects" ? (
          <ProjectsPage projects={projects} chats={chatList} onOpen={newChatIn} onNew={newProject} />
        ) : page?.kind === "project-form" ? (
          <ProjectForm
            key={page.id ?? "new"}
            project={formProject}
            // Leaving the form (saved, made, cancelled, deleted) takes its place in the history,
            // so Back doesn't return to a form that's done.
            onDone={(id, refused) => {
              if (refused?.length) setRefusedOnCreate({ id, refused });
              newChatIn(id);
              navRef.current = "replace";
            }}
            onCancel={() => {
              if (formProject) newChatIn(formProject.id);
              else openProjects();
              navRef.current = "replace";
            }}
            onDeleted={(id) => {
              if (draftProjectId === id) setDraftProjectId(null);
              openProjects();
              navRef.current = "replace";
            }}
          />
        ) : !chat && project ? (
          <ProjectHome
            key={project.id}
            project={project}
            refusedOnCreate={refusedOnCreate?.id === project.id ? refusedOnCreate.refused : undefined}
            onRefusedShown={clearRefused}
            chats={chats.filter((c) => c.projectId === project.id).sort((a, b) => b.updatedAt - a.updatedAt)}
            composer={composer}
            onNotice={setSendError}
            preflight={preflight ?? null}
            onSelect={selectChat}
            onEdit={() => editProject(project.id)}
          />
        ) : !chat ? (
          <div className="flex flex-1 flex-col items-center justify-center px-6 pb-[14vh]">
            <div className="w-full max-w-[720px]">
              <h1 className="mb-7 text-center text-[28px] font-medium tracking-tight">
                {project ? project.name : incognito ? "Incognito chat" : loaded ? greeting(settings.name) : "\u00a0"}
              </h1>
              {incognito && !project && (
                <p className="-mt-5 mb-7 text-center text-sm text-muted-foreground">
                  Not saved, not in Search or exports, and gone when you leave it.
                  {settings.memory?.trim() && " Your “About you” note isn’t sent."}
                  {!providerInfo(settings.provider).local &&
                    ` ${providerInfo(settings.provider).name === "Custom" ? "The model server" : providerInfo(settings.provider).name} still receives what you send.`}
                </p>
              )}
              {project && (
                <p className="-mt-5 mb-7 text-center text-sm text-muted-foreground">
                  {project.instructions.trim() ? "Uses this project's instructions" : "No instructions yet"}
                  {" · "}
                  <button
                    className="underline underline-offset-2 hover:text-foreground"
                    onClick={() => editProject(project.id)}
                  >
                    Edit project
                  </button>
                </p>
              )}
              {composer}
            </div>
            {loaded && needsModel(settings) && !settings.model && (
              <p className="mt-3 text-center text-sm text-muted-foreground">
                No model selected on {providerInfo(settings.provider).name}.
                Choose one below, or{" "}
                <button
                  className="underline underline-offset-2 hover:text-foreground"
                  onClick={() => openSettings()}
                >
                  change provider
                </button>
                .
              </p>
            )}
          </div>
        ) : (
          <>
            <GenUIContext value={genUI}>
              <AgentUIContext value={agentUI}>
                <Thread
                  key={chat.id}
                  chat={chat}
                  streaming={runningId === chat.id || Boolean(agentState)}
                  summarizing={summarizingId === chat.id}
                  onRetry={chat.agent ? undefined : retry}
                  onSettings={openSettings}
                  actions={chat.agent ? undefined : messageActions}
                />
              </AgentUIContext>
            </GenUIContext>
            <div className="mx-auto w-full max-w-[768px] px-6 pb-[22px]">
              {composer}
            </div>
          </>
        )}
      </main>

      {chat && openBlock && blockMessage && (
        <TextPanel
          key={`${blockMessage.id}:${openBlock.key.slice(0, 40)}`}
          chatId={chat.id}
          message={blockMessage}
          blockKey={openBlock.key}
          streaming={status === "streaming" && blockMessage.id === chat.messages.at(-1)?.id}
          onClose={closeBlock}
        />
      )}
      {chat && project && reviewMessage && !(openBlock && blockMessage) && (
        <ReviewPane
          projectId={project.id}
          message={reviewMessage}
          onClose={() => setReviewId(null)}
          onUndo={() => setUndoId(reviewMessage.id)}
        />
      )}
      {chat && project && (
        <UndoDialog
          key={undoId ?? "none"}
          chatId={chat.id}
          projectId={project.id}
          message={chat.messages.find((m) => m.id === undoId) ?? null}
          onOpenChange={(open) => !open && setUndoId(null)}
        />
      )}

      <SearchDialog open={searchOpen} onOpenChange={setSearchOpen} projects={projects} onSelect={selectChat} />

      <SettingsPanel
        section={settingsSection}
        onSection={showSection}
        onClose={closeSettings}
        startImport={importing}
        settings={settings}
        proxy={proxy}
      />
    </div>
  );
}

/** "Good afternoon, Romello" on a new chat. Reads the clock, so only drawn once the store has
 *  loaded (never while prerendering). */
function greeting(name?: string) {
  const hour = new Date().getHours();
  const part = hour >= 5 && hour < 12 ? "morning" : hour >= 12 && hour < 17 ? "afternoon" : "evening";
  const who = name?.trim();
  return `Good ${part}${who ? `, ${who}` : ""}`;
}
