"use client";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SquarePen } from "lucide-react";
import { hasProxy, listModels, streamChat, type ReplySoFar } from "@/lib/client";
import { actions, getState, uid, useChatList, useStore } from "@/lib/store";
import {
  inferProvider,
  needsModel,
  PRESETS,
  providerInfo,
  type Chat,
  type Message,
} from "@/lib/types";
import { toChatMessage, type ChatMessage } from "@/lib/attachments";
import { exportAllChats } from "@/lib/files";
import { historyText } from "@/lib/gen-ui/parts";
import { localTranscriber, pickDictation } from "@/lib/transcribe";
import { GenUIContext, type GenUIActions } from "@/components/gen-ui/context";
import { AttachButton, DraftAttachments, ScreenshotButton, useAttachments } from "./attachments";
import { Composer, type ComposerStatus } from "./composer";
import { FindBar } from "./find-bar";
import { preloadMarkdown } from "./message";
import { ModelPicker } from "./model-picker";
import { SettingsDialog } from "./settings-dialog";
import { Sidebar, SidebarToggle } from "./sidebar";
import { Thread } from "./thread";
import { cn } from "@/lib/utils";

// The sidebar's props stay the same while a reply streams, so it skips those renders.
const MemoSidebar = memo(Sidebar);

function titleFrom(text: string) {
  const line = text.trim().split("\n")[0];
  return line.length > 48
    ? line.slice(0, 45).trimEnd() + "…"
    : line || "New chat";
}

export function ChatApp() {
  const { chats, settings, loaded } = useStore();
  const chatList = useChatList();
  const [activeId, setActiveId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [runningId, setRunningId] = useState<string | null>(null);
  // Why the draft couldn't be sent; the draft stays in the box.
  const [sendError, setSendError] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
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

  useEffect(() => {
    hasProxy().then(async (proxy) => {
      setProxy(proxy);
      // First run on this machine: find a local server (Ollama, LM Studio, llama.cpp) and a chat model.
      if (!proxy || localStorage.getItem("chat-app:settings")) return;
      for (const preset of PRESETS.filter((p) => p.baseUrl.includes("localhost"))) {
        const found = await listModels({ ...getState().settings, provider: inferProvider(preset.baseUrl), baseUrl: preset.baseUrl }).catch(() => null);
        if (!found?.length) continue;
        const model = found.find((m) => !/embed/i.test(m.id)) ?? found[0];
        actions.setSettings({ provider: inferProvider(preset.baseUrl), baseUrl: preset.baseUrl, model: model.id });
        return;
      }
    });
    localTranscriber().then(setLocalVoice);
    if (window.matchMedia("(max-width: 768px)").matches) setSidebarOpen(false);
    // Fetch the markdown renderer after the first screen is up, before any chat needs it.
    if ("requestIdleCallback" in window) requestIdleCallback(preloadMarkdown, { timeout: 2000 });
    else setTimeout(preloadMarkdown, 1000);
  }, []);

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
  // Desktop: the page always follows the system's light or dark, so native menus and dialogs do too.
  useEffect(() => {
    window.chatAppDesktop?.setThemeSource?.("system");
  }, []);
  // Desktop: while a reply streams, ⌘Q or closing the window asks first.
  useEffect(() => {
    window.chatAppDesktop?.setBusy?.(runningId !== null);
  }, [runningId]);

  /** Streams an assistant reply onto the end of `chatId`'s messages. */
  const respond = useCallback(async (chatId: string) => {
    const { settings } = getState();
    const current = getState().chats.find((c) => c.id === chatId);
    if (!current) return;
    const history: ChatMessage[] = current.messages
      .filter((m) => !m.error || m.content)
      .map((m) => {
        const message = toChatMessage(m);
        return m.parts ? { ...message, content: historyText(m, message.content), reply: m } : message;
      });
    if (settings.systemPrompt.trim())
      history.unshift({
        role: "system",
        content: settings.systemPrompt.trim(),
      });

    const reply: Message = {
      id: uid(),
      role: "assistant",
      content: "",
      createdAt: Date.now(),
      model: settings.model,
    };
    actions.updateChat(chatId, (c) => ({
      ...c,
      messages: [...c.messages, reply],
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
    const controller = new AbortController();
    abortRef.current = controller;
    setRunningId(chatId);
    try {
      if (needsModel(settings) && !settings.model)
        throw new Error(
          "Choose a model first: use the model menu in the message box.",
        );
      await streamChat(
        settings,
        history,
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
      else edit((m) => ({ ...m, error: (e as Error).message }));
    } finally {
      abortRef.current = null;
      setRunningId(null);
      if (!stopped) noteFinished();
    }
  }, [noteFinished]);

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
    if (!chat) {
      const created: Chat = {
        id: uid(),
        title: titleFrom(text || attachments.map((a) => a.name).join(", ")),
        messages: [message],
        createdAt: now,
        updatedAt: now,
      };
      actions.upsertChat(created);
      id = created.id;
      setActiveId(id);
    } else {
      actions.upsertChat({
        ...chat,
        messages: [...chat.messages, message],
        updatedAt: now,
      });
    }
    respond(id!);
  };

  const send = () => {
    const text = input.trim();
    const attachments = attach.items;
    if ((!text && !attachments.length) || runningId) return false;
    if (needsModel(settings) && !settings.model) {
      setSendError("Choose a model first, from the model menu in the message box.");
      return false;
    }
    setSendError(null);
    setInput("");
    attach.clear();
    submit(text, attachments);
    return true;
  };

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
        if (runningId === null) submitRef.current(text);
      },
      setWidgetState: (messageId, key, value) =>
        actions.updateChat(activeId ?? "", (c) => ({
          ...c,
          messages: c.messages.map((m) =>
            m.id === messageId ? { ...m, widgetState: { ...m.widgetState, [key]: value } } : m,
          ),
        })),
    }),
    [runningId, activeId],
  );

  // Stable across streamed tokens (it reads the chat from the store), so MessageView's memo holds.
  const chatId = chat?.id;
  const running = runningId !== null;
  const retry = useCallback(() => {
    const current = getState().chats.find((c) => c.id === chatId);
    if (!current || running) return;
    const last = current.messages.at(-1);
    if (last?.role !== "assistant") return;
    actions.updateChat(current.id, (c) => ({
      ...c,
      messages: c.messages.slice(0, -1),
    }));
    respond(current.id);
  }, [chatId, running, respond]);

  const stop = () => abortRef.current?.abort();

  const newChat = useCallback(() => {
    setActiveId(null);
    setInput("");
    if (window.matchMedia("(max-width: 768px)").matches) setSidebarOpen(false);
  }, []);
  const selectChat = useCallback((id: string) => {
    setActiveId(id);
    if (window.matchMedia("(max-width: 768px)").matches) setSidebarOpen(false);
  }, []);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
  const toggleSidebar = useCallback(() => setSidebarOpen((o) => !o), []);

  // ⌘⇧O starts a new chat; ⌘B toggles the sidebar; ⌘, opens settings.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.shiftKey && e.key.toLowerCase() === "o") {
        e.preventDefault();
        newChat();
      } else if (mod && !e.shiftKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        setSidebarOpen((o) => !o);
      } else if (mod && e.key === ",") {
        e.preventDefault();
        setSettingsOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newChat]);

  // The desktop app's menu. Listening means the app sends every menu command here (rather than
  // the shortcuts above), so this handles them all.
  const activeRef = useRef(activeId);
  useEffect(() => {
    activeRef.current = activeId;
  }, [activeId]);
  useEffect(() => {
    return window.chatAppDesktop?.onMenuAction?.((action) => {
      if (action === "new-chat") newChat();
      else if (action === "settings") setSettingsOpen(true);
      else if (action === "toggle-sidebar") setSidebarOpen((o) => !o);
      else if (action === "find") setFindKey((k) => k + 1);
      else if (action === "open-chat-window")
        window.chatAppDesktop?.openWindow?.(activeRef.current ?? undefined);
      else if (action === "export-chats")
        exportAllChats().catch((e) => console.error("Export failed", e));
      else if (action === "import-chats") {
        setImporting(true);
        setSettingsOpen(true);
      }
    });
  }, [newChat]);

  // Desktop: a prompt link (chat://new?prompt=…&model=…) fills a new chat's draft and picks its
  // model. It's never sent for you.
  useEffect(() => {
    return window.chatAppDesktop?.onOpenPrompt?.(({ prompt, model }) => {
      newChat();
      setInput(prompt);
      setSendError(null);
      if (model) actions.setSettings({ model });
    });
  }, [newChat]);

  // Desktop: a screenshot taken with the app's ⌘⇧2 lands in the draft.
  const { addScreenshot } = attach;
  useEffect(() => {
    return window.chatAppDesktop?.onScreenshot?.((dataUrl) => void addScreenshot(dataUrl));
  }, [addScreenshot]);

  // Desktop: a window opened for one chat (Open Chat in New Window) comes with ?chat=<id>.
  useEffect(() => {
    if (!window.chatAppDesktop) return;
    const id = new URLSearchParams(window.location.search).get("chat");
    if (id && getState().chats.some((c) => c.id === id)) setActiveId(id);
  }, []);

  const last = chat?.messages.at(-1);
  const status: ComposerStatus =
    runningId !== null && runningId === chat?.id
      ? last?.content || last?.reasoning
        ? "streaming"
        : "submitted"
      : runningId !== null
        ? "streaming"
        : sendError || last?.error
          ? "error"
          : "ready";

  const composer = (
    <>
      <Composer
        value={input}
        onChange={(v) => {
          setInput(v);
          if (sendError) setSendError(null);
        }}
        onSend={send}
        onStop={stop}
        status={status}
        placeholder={chat ? "Reply…" : "Write a message"}
        attachments={
          <DraftAttachments items={attach.items} onRemove={attach.remove} />
        }
        hasAttachments={attach.items.length > 0}
        dictation={dictation}
        onNotice={attach.setError}
        onPaste={(e) => {
          const files = [...e.clipboardData.files];
          if (!files.length) return;
          e.preventDefault();
          void attach.addFiles(files);
        }}
        controls={
          <>
          <AttachButton
            onFiles={attach.addFiles}
            onPickDesktop={attach.pickDesktop}
          />
          <ScreenshotButton onShot={attach.addScreenshot} />
          <ModelPicker
            settings={settings}
            onOpenSettings={() => setSettingsOpen(true)}
          />
          </>
        }
      />
      {/* The start screen already says this under the box. */}
      {sendError && chat && (
        <p role="alert" className="mt-2 px-1 text-sm text-destructive">
          {sendError}
        </p>
      )}
      {attach.error && (
        <p role="alert" className="mt-2 px-1 text-sm text-destructive">
          {attach.error}
        </p>
      )}
    </>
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
          <div className="fixed inset-y-0 left-0 z-40 md:static">
            <MemoSidebar
              chats={chatList}
              activeId={activeId}
              onSelect={selectChat}
              onSettings={openSettings}
              onNewChat={newChat}
              onToggle={toggleSidebar}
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
          <span className="truncate text-sm font-medium">{chat?.title ?? ""}</span>
        </header>

        {findKey > 0 && (
          <FindBar
            focusKey={findKey}
            onClose={() => {
              setFindKey(0);
              document.querySelector<HTMLTextAreaElement>("main textarea")?.focus();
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
        {!chat ? (
          <div className="flex flex-1 flex-col items-center justify-center px-6 pb-[14vh]">
            <div className="w-full max-w-[720px]">
              <h1 className="mb-7 text-center text-[28px] font-medium tracking-tight">
                New chat
              </h1>
              {composer}
            </div>
            {loaded && needsModel(settings) && !settings.model && (
              <p className="mt-3 text-center text-sm text-muted-foreground">
                No model selected on {providerInfo(settings.provider).name}.
                Choose one below, or{" "}
                <button
                  className="underline underline-offset-2 hover:text-foreground"
                  onClick={() => setSettingsOpen(true)}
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
              <Thread
                key={chat.id}
                chat={chat}
                streaming={runningId === chat.id}
                onRetry={retry}
              />
            </GenUIContext>
            <div className="mx-auto w-full max-w-[768px] px-6 pb-[22px]">
              {composer}
            </div>
          </>
        )}
      </main>

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={(open) => {
          setSettingsOpen(open);
          if (!open) setImporting(false);
        }}
        startImport={importing}
        settings={settings}
        proxy={proxy}
      />
    </div>
  );
}
