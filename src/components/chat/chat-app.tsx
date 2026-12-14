"use client";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { ArrowDown, SquarePen } from "lucide-react";
import { hasProxy, listModels, streamChat } from "@/lib/client";
import { actions, getState, uid, useChatList, useStore } from "@/lib/store";
import { PRESETS, type Chat, type Message } from "@/lib/types";
import { Composer } from "./composer";
import { MessageView, preloadMarkdown } from "./message";
import { ModelPicker } from "./model-picker";
import { SettingsDialog } from "./settings-dialog";
import { Sidebar, SidebarToggle } from "./sidebar";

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
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [proxy, setProxy] = useState(true);
  const [atBottom, setAtBottom] = useState(true);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);

  const chat = chats.find((c) => c.id === activeId) ?? null;

  useEffect(() => {
    hasProxy().then(async (proxy) => {
      setProxy(proxy);
      // First run on this machine: find a local server (Ollama, LM Studio, llama.cpp) and a chat model.
      if (!proxy || localStorage.getItem("chat-app:settings")) return;
      for (const preset of PRESETS.filter((p) => p.baseUrl.includes("localhost"))) {
        const found = await listModels({ ...getState().settings, baseUrl: preset.baseUrl }).catch(() => null);
        if (!found?.length) continue;
        const model = found.find((m) => !/embed/i.test(m.id)) ?? found[0];
        actions.setSettings({ baseUrl: preset.baseUrl, model: model.id });
        return;
      }
    });
    if (window.matchMedia("(max-width: 768px)").matches) setSidebarOpen(false);
    // Fetch the markdown renderer after the first screen is up, before any chat needs it.
    if ("requestIdleCallback" in window) requestIdleCallback(preloadMarkdown, { timeout: 2000 });
    else setTimeout(preloadMarkdown, 1000);
  }, []);

  // Keep the view pinned to the newest text while it streams, unless the reader scrolled up.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [chat?.messages]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    stickRef.current = bottom;
    setAtBottom(bottom);
  };

  const scrollToBottom = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickRef.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  /** Streams an assistant reply onto the end of `chatId`'s messages. */
  const respond = useCallback(async (chatId: string) => {
    const { settings } = getState();
    const current = getState().chats.find((c) => c.id === chatId);
    if (!current) return;
    const history = current.messages
      .filter((m) => !m.error || m.content)
      .map((m) => ({ role: m.role, content: m.content }));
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

    // Tokens arrive faster than the screen redraws; apply them to the store once per frame.
    const pending = { content: "", reasoning: "" };
    let frame: number | null = null;
    const flush = () => {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
      const { content, reasoning } = pending;
      if (!content && !reasoning) return;
      pending.content = pending.reasoning = "";
      edit((m) => ({
        ...m,
        content: m.content + content,
        ...(reasoning && { reasoning: (m.reasoning ?? "") + reasoning }),
      }));
    };

    const controller = new AbortController();
    abortRef.current = controller;
    setRunningId(chatId);
    stickRef.current = true;
    try {
      if (!settings.model)
        throw new Error(
          "Choose a model first: use the menu under the message box.",
        );
      await streamChat(
        settings,
        history,
        (text, kind) => {
          if (kind === "content") pending.content += text;
          else pending.reasoning += text;
          frame ??= requestAnimationFrame(flush);
        },
        controller.signal,
      );
      flush();
    } catch (e) {
      flush();
      if ((e as Error).name !== "AbortError")
        edit((m) => ({ ...m, error: (e as Error).message }));
    } finally {
      abortRef.current = null;
      setRunningId(null);
    }
  }, []);

  const send = () => {
    const text = input.trim();
    if (!text || runningId) return;
    const now = Date.now();
    const message: Message = {
      id: uid(),
      role: "user",
      content: text,
      createdAt: now,
    };
    let id = activeId;
    if (!chat) {
      const created: Chat = {
        id: uid(),
        title: titleFrom(text),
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
    setInput("");
    respond(id!);
  };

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
  const closeSidebar = useCallback(() => setSidebarOpen(false), []);
  const openSettings = useCallback(() => setSettingsOpen(true), []);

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

  const composer = (
    <Composer
      value={input}
      onChange={setInput}
      onSend={send}
      onStop={stop}
      running={runningId !== null}
      placeholder={chat ? "Reply…" : "Ask anything"}
      footer={
        <ModelPicker
          settings={settings}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      }
    />
  );

  return (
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
              onNew={newChat}
              onToggle={closeSidebar}
              onSettings={openSettings}
            />
          </div>
        </>
      )}

      <main className="relative flex min-w-0 flex-1 flex-col">
        <header
          className={`drag flex h-13 shrink-0 items-center gap-1 px-2 ${sidebarOpen ? "" : "desktop-inset"}`}
        >
          {!sidebarOpen && (
            <>
              <SidebarToggle onClick={() => setSidebarOpen(true)} />
              <button
                onClick={newChat}
                aria-label="New chat"
                className="no-drag flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <SquarePen className="size-[18px]" />
              </button>
            </>
          )}
          <span className="truncate px-2 text-sm font-medium">
            {chat?.title ?? ""}
          </span>
        </header>

        {/* No chat is open on first render, so the server can paint the start screen; only the
            server hint waits for stored settings. */}
        {!chat ? (
          <div className="flex flex-1 flex-col items-center justify-center px-4 pb-[12vh]">
            <h1 className="mb-8 text-center text-[28px] font-medium tracking-tight">
              What can I help with?
            </h1>
            <div className="w-full max-w-3xl">{composer}</div>
            {loaded && !settings.model && (
              <p className="mt-3 text-center text-sm text-muted-foreground">
                Connected to {settings.baseUrl}.{" "}
                <button
                  className="underline underline-offset-2"
                  onClick={() => setSettingsOpen(true)}
                >
                  Change server
                </button>
              </p>
            )}
          </div>
        ) : (
          <>
            <div
              ref={scrollRef}
              onScroll={onScroll}
              className="flex-1 overflow-y-auto"
            >
              <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 pt-4 pb-10">
                {chat?.messages.map((m, i) => (
                  <MessageView
                    key={m.id}
                    message={m}
                    streaming={
                      runningId === chat.id && i === chat.messages.length - 1
                    }
                    onRetry={
                      i === chat.messages.length - 1 && m.role === "assistant"
                        ? retry
                        : undefined
                    }
                  />
                ))}
              </div>
            </div>
            {!atBottom && (
              <button
                onClick={scrollToBottom}
                aria-label="Scroll to bottom"
                className="absolute bottom-36 left-1/2 flex size-8 -translate-x-1/2 items-center justify-center rounded-full border bg-background shadow-sm"
              >
                <ArrowDown className="size-4" />
              </button>
            )}
            <div className="mx-auto w-full max-w-3xl px-4 pb-4">
              {composer}
              <p className="pt-2 text-center text-xs text-muted-foreground">
                Models make mistakes. Check what matters.
              </p>
            </div>
          </>
        )}
      </main>

      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        settings={settings}
        proxy={proxy}
      />
    </div>
  );
}
