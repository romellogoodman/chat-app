"use client";
// Settings, laid out like Claude desktop's: a large panel over the dimmed window with a search,
// grouped sections on the left and rows on the right. Every change saves at once; the header says
// what changed last, with Undo.
import { useCallback, useEffect, useRef, useState, type ComponentType, type RefObject } from "react";
import { Dialog } from "@base-ui/react/dialog";
import {
  Archive,
  Check,
  ChevronRight,
  Copy,
  Cpu,
  FileText,
  Keyboard,
  LayoutGrid,
  Palette,
  RefreshCw,
  RotateCw,
  Search,
  SquareTerminal,
  X,
} from "lucide-react";
import { listModels } from "@/lib/client";
import { MEMORY_MAX_CHARS } from "@/lib/memory";
import { bridgeText } from "@/lib/messages";
import { CONTEXT_CHOICES, contextLength, shortTokens } from "@/lib/context";
import { exportAllChats, importChatsFile } from "@/lib/files";
import { MODE_ABOUT, MODE_LABELS } from "@/lib/agent";
import { chatModels, type ModelInfo } from "@/lib/openai";
import { PROMPT_PRESETS } from "@/lib/prompts";
import { actions, keysInKeychain, storageKind, useChatList } from "@/lib/store";
import { storageEstimate } from "@/lib/storage/indexeddb";
import {
  ANTHROPIC_DEFAULT_MODEL,
  PROVIDERS,
  needsModel,
  providerInfo,
  type ApprovalMode,
  type Connection,
  type Interactive,
  type Provider,
  type Settings,
  type Theme,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import type { DictateAnywhereStatus, ModelServer, ModelServerId, UpdateCheck } from "../../../../desktop/bridge";
import { useSyncRows } from "./sync";
import { Kbd, Row, Segmented, Select, Switch, button, field, rowMatches, type RowSpec } from "./ui";

const SECTIONS = [
  { id: "model", name: "Model", icon: Cpu, group: 0 },
  { id: "prompts", name: "Prompts", icon: FileText, group: 0 },
  { id: "replies", name: "Replies", icon: LayoutGrid, group: 0 },
  { id: "chats", name: "Chats", icon: Archive, group: 1 },
  { id: "appearance", name: "Appearance", icon: Palette, group: 1 },
  { id: "agents", name: "Agent chats", icon: SquareTerminal, group: 2 },
  { id: "shortcuts", name: "Shortcuts", icon: Keyboard, group: 2 },
  { id: "updates", name: "Updates", icon: RefreshCw, group: 2 },
] as const satisfies readonly { id: string; name: string; icon: ComponentType<{ className?: string }>; group: number }[];

export type SectionId = (typeof SECTIONS)[number]["id"];

export function isSection(value: string | null): value is SectionId {
  return SECTIONS.some((s) => s.id === value);
}

export function SettingsPanel({
  section,
  onSection,
  onClose,
  settings,
  proxy,
  startImport,
}: {
  /** The section showing; null when Settings is closed. */
  section: SectionId | null;
  onSection: (id: SectionId) => void;
  onClose: () => void;
  settings: Settings;
  proxy: boolean;
  /** Opened from File › Import Chats…: ask for the file as it opens. */
  startImport?: boolean;
}) {
  // Opens with the search focused (not the close button, whose ring read as a selection); on a
  // phone, nothing, so the keyboard stays down.
  const searchRef = useRef<HTMLInputElement>(null);
  return (
    <Dialog.Root open={section !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-black/25 duration-100 data-closed:animate-out data-closed:fade-out-0 data-open:animate-in data-open:fade-in-0 dark:bg-black/45" />
        <Dialog.Popup
          data-agent-hidden
          initialFocus={(type) => (type === "touch" ? false : searchRef.current)}
          className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-popover text-popover-foreground outline-none duration-100 data-closed:animate-out data-closed:fade-out-0 data-open:animate-in data-open:fade-in-0 sm:inset-auto sm:top-1/2 sm:left-1/2 sm:h-[min(712px,calc(100dvh-4rem))] sm:w-[min(1040px,calc(100vw-4rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:shadow-[0_16px_48px_rgb(0_0_0/0.14)] sm:ring-1 sm:ring-foreground/10 sm:data-open:zoom-in-[0.98] dark:sm:shadow-[0_16px_48px_rgb(0_0_0/0.5)]"
        >
          {/* Mounted only while open, so Undo starts empty each time. */}
          {section && (
            <Body searchRef={searchRef} section={section} onSection={onSection} settings={settings} proxy={proxy} startImport={startImport} />
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

type Status = { text: string; error?: boolean } | null;

function Body({
  searchRef,
  section,
  onSection,
  settings,
  proxy,
  startImport,
}: {
  searchRef: RefObject<HTMLInputElement | null>;
  section: SectionId;
  onSection: (id: SectionId) => void;
  settings: Settings;
  proxy: boolean;
  startImport?: boolean;
}) {
  const [desktop] = useState(() => (typeof window === "undefined" ? undefined : window.chatAppDesktop));
  const [query, setQuery] = useState("");
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);

  // What changed last and the settings from before it. Typing in one field is one change.
  const [last, setLast] = useState<{ text: string; before: Settings } | null>(null);
  const settingsRef = useRef(settings);
  useEffect(() => {
    settingsRef.current = settings;
  });
  const change = useCallback((patch: Partial<Settings>, text: string) => {
    setLast((l) => ({ text, before: l?.text === text ? l.before : settingsRef.current }));
    actions.setSettings(patch);
  }, []);
  const undo = () => {
    if (!last) return;
    actions.restoreSettings(last.before);
    setLast(null);
  };

  const info = providerInfo(settings.provider);
  const models = useModels(settings);
  const servers = useServers(desktop, models.reload);
  // The Mac app's local servers sit in Model, after the provider's own rows and before Advanced.
  const modelOnly = modelRows({ settings, info, models, change, proxy, desktop: Boolean(desktop) });
  const advancedAt = modelOnly.findIndex((r) => r.sub === "Advanced");
  const split = advancedAt < 0 ? modelOnly.length : advancedAt;
  const rows: Record<SectionId, RowSpec[]> = {
    model: [...modelOnly.slice(0, split), ...servers.rows, ...modelOnly.slice(split)],
    prompts: promptRows(settings, change),
    replies: replyRows(settings, change),
    chats: useChatRows(startImport),
    appearance: appearanceRows(settings, change),
    agents: desktop
      ? [
          {
            id: "approval",
            label: "Approval",
            hint: "How new agent chats start when their project sets none. Each chat can change it.",
            keywords: "agent ask edits allow prompt permission",
            control: (
              <Select<ApprovalMode>
                label="Approval"
                value={settings.approvalMode ?? "ask"}
                choices={(Object.keys(MODE_LABELS) as ApprovalMode[]).map((m) => ({
                  value: m,
                  label: MODE_LABELS[m],
                  detail: MODE_ABOUT[m],
                }))}
                onChange={(m) => change({ approvalMode: m }, `Approval set to ${MODE_LABELS[m]}`)}
              />
            ),
          },
        ]
      : [],
    shortcuts: [...useShortcutRows(desktop), ...useDictateRows(desktop)],
    updates: useUpdateRows(desktop),
  };
  const visible = SECTIONS.filter((s) => rows[s.id].length > 0);
  const current = rows[section].length ? section : "model";
  const hits = words.length
    ? visible
        .map((s) => ({ ...s, rows: rows[s.id].filter((r) => rowMatches(r, s.name, words)) }))
        .filter((s) => s.rows.length)
    : [];
  const hitCount = (id: SectionId) => hits.find((h) => h.id === id)?.rows.length ?? 0;
  const heading = SECTIONS.find((s) => s.id === current)!;

  return (
    <>
      <header className="flex h-13 shrink-0 items-center gap-3 border-b border-border px-4 sm:px-5">
        <Dialog.Title className="text-[15px] font-medium">Settings</Dialog.Title>
        <div className="ml-auto flex min-w-0 items-center gap-2">
          {last && (
            <>
              <span role="status" className="flex min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground">
                <Check className="size-3.5 shrink-0" />
                <span className="truncate">{last.text}</span>
              </span>
              <button type="button" onClick={undo} className={cn(button, "h-7 px-2.5")}>
                Undo
              </button>
            </>
          )}
          <Dialog.Close
            aria-label="Close"
            className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <X className="size-4" />
          </Dialog.Close>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        <nav className="flex shrink-0 flex-col border-border sm:w-[220px] sm:border-r">
          <div className="p-3 pb-2">
            <label className={cn(field, "flex items-center gap-2 focus-within:ring-2 focus-within:ring-ring/50")}>
              <Search className="size-3.5 shrink-0 text-muted-foreground" />
              <input
                ref={searchRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Escape" && query && (e.stopPropagation(), setQuery(""))}
                placeholder="Search settings"
                aria-label="Search settings"
                className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-faint [&::-webkit-search-cancel-button]:hidden"
              />
              {query && (
                <button type="button" aria-label="Clear search" onClick={() => setQuery("")} className="text-muted-foreground hover:text-foreground">
                  <X className="size-3.5" />
                </button>
              )}
            </label>
          </div>
          <ul className="flex gap-0.5 overflow-x-auto px-3 pb-2 sm:flex-1 sm:flex-col sm:overflow-y-auto">
            {visible.map((s, i) => {
              const count = hitCount(s.id);
              const dim = words.length > 0 && count === 0;
              const breakBefore = i > 0 && visible[i - 1].group !== s.group;
              return (
                <li key={s.id} className="shrink-0">
                  {breakBefore && (
                    <div className="hidden sm:block">
                      <div className="mx-2 my-2 border-t border-border" />
                      {s.group === 2 && <div className="px-2.5 pt-1 pb-1.5 text-xs text-faint">Mac app</div>}
                    </div>
                  )}
                  <button
                    type="button"
                    aria-current={!words.length && s.id === current ? "page" : undefined}
                    onClick={() => {
                      setQuery("");
                      onSection(s.id);
                    }}
                    className={cn(
                      "flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-sm whitespace-nowrap outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring/50 aria-[current=page]:bg-foreground/[0.07]",
                      dim && "text-faint",
                    )}
                  >
                    <s.icon className={cn("size-4 shrink-0", dim ? "text-faint" : "text-muted-foreground")} />
                    <span className="flex-1 text-left">{s.name}</span>
                    {count > 0 && <span className="text-xs text-muted-foreground tabular-nums">{count}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="hidden items-center justify-between px-5 py-4 text-xs text-faint sm:flex">
            <span>{desktop?.version ? `Chat ${desktop.version}` : "Chat"}</span>
            <span>Saves as you go</span>
          </div>
        </nav>

        <div className="min-h-0 flex-1 overflow-y-auto border-t border-border sm:border-t-0">
          <div className="max-w-[760px] px-5 pt-5 pb-10 sm:px-7">
            {words.length ? (
              hits.length ? (
                hits.map((s) => (
                  <section key={s.id} className="mb-4">
                    <div className="flex items-center gap-1 pt-1 text-xs text-muted-foreground">
                      {s.group === 2 && (
                        <>
                          Mac app <ChevronRight className="size-3" />
                        </>
                      )}
                      {s.name} <ChevronRight className="size-3" />
                    </div>
                    {s.rows.map((r) => (
                      <Row key={r.id} row={r} words={words} />
                    ))}
                  </section>
                ))
              ) : (
                <p className="pt-2 text-sm text-muted-foreground">No setting matches “{query}”.</p>
              )
            ) : (
              <section>
                <h2 className="mb-1 text-base font-medium">{heading.name}</h2>
                {rows[current].map((r) => (
                  <div key={r.id}>
                    {r.sub && <h3 className="pt-6 pb-1 text-sm font-medium">{r.sub}</h3>}
                    <Row row={r} words={[]} />
                  </div>
                ))}
              </section>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

type Change = (patch: Partial<Settings>, text: string) => void;

// ── Model ──────────────────────────────────────────────────────────────────────────────────────

type Models = { list: ModelInfo[] | null; error: string | null; loading: boolean; reload: () => void };

/** The models of the server in Settings; asked again when its address or key changes. */
function useModels(settings: Settings): Models {
  const [list, setList] = useState<ModelInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const request = useRef(0);
  const target = useRef(settings);
  useEffect(() => {
    target.current = settings;
  });
  const { provider, baseUrl, apiKey } = settings;
  useEffect(() => {
    const id = ++request.current;
    // Typing an address asks once it settles.
    const timer = setTimeout(() => {
      const s = target.current;
      if (!s.baseUrl.trim()) {
        setList(null);
        setError(null);
        setLoading(false);
        return;
      }
      setLoading(true);
      listModels({ ...s, baseUrl: s.baseUrl.trim() })
        .then((all) => {
          if (id !== request.current) return;
          const chat = chatModels(all);
          setList(chat);
          setError(null);
          // Where a model is required and none is chosen, start with the first one.
          const now = target.current;
          if (!now.model && chat.length && needsModel(now)) actions.setSettings({ model: chat[0].id });
        })
        .catch((e) => {
          if (id !== request.current) return;
          setList(null);
          setError((e as Error).message);
        })
        .finally(() => id === request.current && setLoading(false));
    }, tick ? 0 : 350);
    return () => clearTimeout(timer);
  }, [provider, baseUrl, apiKey, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { list, error, loading, reload };
}

const LOADED = "__loaded";
const TEMPERATURES = ["0", "0.2", "0.4", "0.7", "1", "1.3"];

function modelRows({
  settings,
  info,
  models,
  change,
  proxy,
  desktop,
}: {
  settings: Settings;
  info: ReturnType<typeof providerInfo>;
  models: Models;
  change: Change;
  proxy: boolean;
  desktop: boolean;
}): RowSpec[] {
  const optional = !needsModel(settings);
  const chooseProvider = (id: Provider) => {
    if (id === settings.provider) return;
    // Remember this provider's address, key and model, and bring back the other's.
    const providers = {
      ...settings.providers,
      [settings.provider]: { baseUrl: settings.baseUrl, apiKey: settings.apiKey, model: settings.model },
    };
    const saved = providers[id];
    change(
      {
        provider: id,
        providers,
        baseUrl: saved?.baseUrl || providerInfo(id).baseUrl,
        apiKey: saved?.apiKey ?? "",
        model: saved?.model ?? (id === "anthropic" ? ANTHROPIC_DEFAULT_MODEL : ""),
      },
      `Provider set to ${providerInfo(id).name}`,
    );
  };

  const corsAdvice =
    settings.provider === "ollama"
      ? " Ollama answers this page only when started with OLLAMA_ORIGINS set to this site."
      : info.local
        ? ` Turn on CORS in ${info.name}'s server settings.`
        : "";
  // Already in plain words, with what to allow when the browser was refused (src/lib/messages.ts).
  const modelError = models.error;

  const ids = models.list?.map((m) => m.id) ?? [];
  const choices = [
    ...(optional ? [{ value: LOADED, label: "Loaded model", detail: `Whatever is loaded in ${info.name}` }] : []),
    ...(models.list ?? []).map((m) => ({ value: m.id, label: m.name ?? m.id, detail: m.name ? m.id : undefined })),
    ...(settings.model && !ids.includes(settings.model) ? [{ value: settings.model, label: settings.model }] : []),
  ];
  const reloadButton = (
    <button
      type="button"
      onClick={models.reload}
      disabled={models.loading}
      className="flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-sm text-muted-foreground outline-none hover:bg-accent hover:text-foreground disabled:opacity-60"
    >
      <RotateCw className={cn("size-3.5", models.loading && "animate-spin")} /> Reload from {info.name}
    </button>
  );
  const showMenu = optional || (models.list?.length ?? 0) > 0;
  const modelName = settings.model || "the loaded model";

  const savedWhere = keysInKeychain() ? "Saved encrypted, with a key in your Mac's Keychain." : "Saved in this browser.";

  const rows: RowSpec[] = [
    {
      id: "provider",
      label: "Provider",
      hint: "Where replies come from. Each keeps its own address, key and model.",
      keywords: "ollama lm studio llama.cpp openai openrouter anthropic claude custom server",
      control: (
        <Select<Provider>
          label="Provider"
          value={settings.provider}
          choices={PROVIDERS.map((p) => ({
            value: p.id,
            label: p.name,
            detail: p.local
              ? "On this computer"
              : p.id === "openrouter"
                ? "Many companies' models, one key"
                : p.id === "custom"
                  ? "Any OpenAI-compatible server"
                  : undefined,
          }))}
          onChange={chooseProvider}
        />
      ),
    },
  ];
  if (info.local || settings.provider === "custom")
    rows.push({
      id: "address",
      label: "Address",
      hint:
        settings.provider === "custom"
          ? "Any server that speaks the OpenAI API, ending in /v1."
          : `Where ${info.name}'s server listens.`,
      keywords: "url base server port",
      control: (
        <input
          aria-label="Address"
          value={settings.baseUrl}
          onChange={(e) => change({ provider: settings.provider, baseUrl: e.target.value }, "Address changed")}
          onBlur={(e) => {
            const v = e.target.value.trim();
            if (v !== settings.baseUrl) actions.setSettings({ provider: settings.provider, baseUrl: v });
          }}
          placeholder={info.baseUrl || "http://localhost:8000/v1"}
          spellCheck={false}
          className={cn(field, "w-64 max-w-full font-mono text-[13px]")}
        />
      ),
    });
  if (info.apiKey)
    rows.push({
      id: "key",
      label: "API key",
      hint:
        settings.provider === "anthropic" && proxy
          ? `${savedWhere} Leave it empty to use this computer's ANTHROPIC_API_KEY or ant auth login.`
          : savedWhere,
      keywords: "token secret keychain",
      control: (
        <input
          aria-label="API key"
          type="password"
          value={settings.apiKey}
          onChange={(e) => change({ apiKey: e.target.value }, "API key changed")}
          placeholder={settings.provider === "anthropic" ? "sk-ant-…" : settings.provider === "openai" ? "sk-…" : settings.provider === "openrouter" ? "sk-or-…" : "Optional"}
          autoComplete="off"
          className={cn(field, "w-64 max-w-full")}
        />
      ),
    });
  rows.push(
    {
      id: "model",
      label: "Model",
      hint: optional
        ? `Sent with each message. ${info.name} can also use whatever it has loaded.`
        : "Sent with each message.",
      keywords: "llm weights",
      note:
        modelError ||
        (models.list?.length === 0 && !optional ? `${info.name} has no models loaded.` : undefined),
      noteTone: modelError ? "error" : undefined,
      control: showMenu ? (
        <Select
          label="Model"
          mono
          value={settings.model || LOADED}
          choices={choices}
          onChange={(v) =>
            change({ model: v === LOADED ? "" : v }, `Model set to ${v === LOADED ? "the loaded model" : v}`)
          }
          className="w-72 max-w-full"
          footer={reloadButton}
        />
      ) : (
        <>
          <input
            aria-label="Model id"
            value={settings.model}
            onChange={(e) => change({ model: e.target.value }, "Model changed")}
            placeholder="Model id"
            spellCheck={false}
            className={cn(field, "w-56 max-w-full font-mono text-[13px]")}
          />
          <button type="button" aria-label="Reload models" onClick={models.reload} disabled={models.loading} className={cn(button, "px-2")}>
            <RotateCw className={cn(models.loading && "animate-spin")} />
          </button>
        </>
      ),
    },
    {
      id: "context",
      label: "Context length",
      hint: `For ${modelName}: how much fits in one message to the model. Chat reads it from the server when the server says; choose one here to override. A chat that outgrows it has its oldest messages summarized.`,
      keywords: "tokens window size trim compact summarize",
      control: (
        <Select
          label="Context length"
          value={String(contextLength(settings))}
          // The server's own figure may be none of the round choices (200,000, say): list it too.
          choices={[...new Set([...CONTEXT_CHOICES, contextLength(settings)])]
            .sort((a, b) => a - b)
            .map((n) => ({ value: String(n), label: `${shortTokens(n)} tokens` }))}
          onChange={(v) =>
            change(
              { contextLengths: { ...settings.contextLengths, [settings.model || "*"]: Number(v) } },
              `Context length set to ${shortTokens(Number(v))}`,
            )
          }
        />
      ),
    },
    {
      id: "temperature",
      label: "Temperature",
      hint: "Lower is steadier, higher is looser. Default leaves it to the server.",
      keywords: "sampling randomness creativity",
      note: settings.provider === "anthropic" && settings.temperature !== undefined ? "Not sent to Claude: its API takes none." : undefined,
      control: (
        <Select
          label="Temperature"
          value={settings.temperature === undefined ? "default" : String(settings.temperature)}
          choices={[{ value: "default", label: "Default" }, ...TEMPERATURES.map((t) => ({ value: t, label: t }))]}
          onChange={(v) =>
            change(
              { temperature: v === "default" ? undefined : Number(v) },
              v === "default" ? "Temperature set to Default" : `Temperature set to ${v}`,
            )
          }
        />
      ),
    },
  );
  // On desktop requests always go through the app.
  if (!desktop) {
    const connections: { value: Connection; label: string; disabled?: boolean }[] = [
      { value: "auto", label: "Automatic" },
      { value: "server", label: "Through this app", disabled: !proxy },
      { value: "browser", label: "From the browser" },
    ];
    rows.push({
      id: "connection",
      sub: "Advanced",
      label: "Send requests",
      hint: proxy
        ? "Automatic goes through this app, so local servers need no setup."
        : "This site can't forward requests, so your browser calls the server directly.",
      keywords: "cors proxy browser network",
      note: !proxy && corsAdvice ? corsAdvice.trim() : undefined,
      control: (
        <Select<Connection>
          label="Send requests"
          value={settings.connection}
          choices={connections}
          onChange={(v) => change({ connection: v }, `Send requests: ${connections.find((c) => c.value === v)!.label}`)}
        />
      ),
    });
  }
  return rows;
}

// ── Prompts and replies ────────────────────────────────────────────────────────────────────────

function promptRows(settings: Settings, change: Change): RowSpec[] {
  const preset = PROMPT_PRESETS.find((p) => p.id === settings.promptId);
  const choose = (id: string) => {
    const picked = PROMPT_PRESETS.find((p) => p.id === id);
    if (picked) return change({ promptId: id, systemPrompt: picked.text }, `System prompt set to ${picked.name}`);
    // Custom starts from what it held before, or from the preset you were on.
    const text = settings.customPrompt || preset?.text || settings.systemPrompt;
    change({ promptId: "custom", systemPrompt: text, customPrompt: text }, "System prompt set to Custom");
  };
  const editAsCustom = () => {
    const text = preset?.text ?? settings.systemPrompt;
    change({ promptId: "custom", systemPrompt: text, customPrompt: text }, "System prompt set to Custom");
  };
  return [
    {
      id: "system",
      label: "System prompt",
      hint: "Every new chat starts with it. Projects add their instructions after.",
      keywords: "instructions persona default concise code editor tutor custom",
      control: (
        <Select
          label="System prompt"
          value={settings.promptId}
          choices={[
            ...PROMPT_PRESETS.map((p) => ({ value: p.id, label: p.name, detail: p.about })),
            { value: "custom", label: "Custom", detail: "Your own text" },
          ]}
          onChange={choose}
        />
      ),
      below: preset ? (
        <div className="rounded-xl bg-foreground/[0.035] dark:bg-foreground/[0.06]">
          <div className="flex items-center justify-between gap-3 px-3.5 pt-2.5 text-xs text-muted-foreground">
            <span>What {preset.name} sends</span>
            <button type="button" onClick={editAsCustom} className={cn(button, "h-7 px-2.5 text-[13px]")}>
              Edit as Custom
            </button>
          </div>
          <p className="max-h-44 overflow-y-auto px-3.5 pt-2 pb-3 text-[13px] leading-relaxed whitespace-pre-wrap text-muted-foreground">
            {preset.text}
          </p>
        </div>
      ) : (
        <div>
          <textarea
            aria-label="Custom system prompt"
            value={settings.systemPrompt}
            onChange={(e) =>
              change({ systemPrompt: e.target.value, customPrompt: e.target.value }, "Custom prompt edited")
            }
            placeholder="Leave empty for no system prompt"
            rows={8}
            className={cn(field, "h-auto w-full resize-y py-2 leading-relaxed")}
          />
          <p className="mt-1.5 text-xs text-muted-foreground">
            {"{{date}}"} and {"{{model}}"} are filled in when you send.
          </p>
        </div>
      ),
    },
    {
      id: "memory",
      label: "About you",
      hint: "Sent after the system prompt to the model server each chat uses, which may be a company online. Not sent in incognito chats.",
      keywords: "memory remember personal profile preferences",
      below: (
        <div>
          <textarea
            aria-label="About you"
            value={settings.memory ?? ""}
            onChange={(e) => change({ memory: e.target.value }, "About you changed")}
            placeholder="What models should know in every chat. I live in Lisbon. I prefer short answers."
            maxLength={MEMORY_MAX_CHARS}
            rows={4}
            className={cn(field, "h-auto w-full resize-y py-2 leading-relaxed")}
          />
          <p className="mt-1.5 text-right text-xs text-muted-foreground tabular-nums">
            {(settings.memory ?? "").length.toLocaleString()} of {MEMORY_MAX_CHARS.toLocaleString()} characters
          </p>
        </div>
      ),
    },
  ];
}

function replyRows(settings: Settings, change: Change): RowSpec[] {
  const modes: { value: Interactive; label: string }[] = [
    { value: "off", label: "Off" },
    { value: "tools", label: "Tools" },
    { value: "json", label: "Inline JSON" },
  ];
  const hint =
    settings.interactive === "off"
      ? "Replies are text. Turn this on to let the model show variants, choices, charts and checklists."
      : settings.interactive === "tools"
        ? settings.provider === "anthropic"
          ? "Claude gets the widgets as inline JSON, since this app talks to it without tools."
          : "The model shows widgets by calling tools. Needs a model that calls tools well, like Qwen or Gemma 4."
        : "Adds a prompt that tells the model to write widgets as JSON in its text. For models that call tools poorly.";
  return [
    {
      id: "interactive",
      label: "Interactive replies",
      hint,
      keywords: "widgets variants choices chart steps generative ui tools json",
      control: (
        <Select<Interactive>
          label="Interactive replies"
          value={settings.interactive}
          choices={modes}
          onChange={(v) => change({ interactive: v }, `Interactive replies: ${modes.find((m) => m.value === v)!.label}`)}
        />
      ),
    },
  ];
}

// ── Chats and appearance ───────────────────────────────────────────────────────────────────────

function useChatRows(startImport?: boolean): RowSpec[] {
  const count = useChatList().length;
  const [exported, setExported] = useState<Status>(null);
  const [imported, setImported] = useState<Status>(null);
  const [pictures, setPictures] = useState(true);
  const run = (task: () => Promise<string | null>, set: (s: Status) => void) =>
    task().then(
      (text) => set(text ? { text } : null),
      // From the desktop app's dialogs the message comes wrapped; show only its own words.
      (e) => set({ text: bridgeText(e), error: true }),
    );
  const started = useRef(false);
  useEffect(() => {
    if (!startImport || started.current) return;
    started.current = true;
    void run(importChatsFile, setImported);
  }, [startImport]);
  const kept = useKeptRow();
  const sync = useSyncRows();
  return [
    ...(kept ? [kept] : []),
    {
      id: "export",
      label: "Export all chats",
      hint: "One .zip with every chat and widget, and each picture once; your API key isn't in it.",
      keywords: "backup save download file zip pictures images",
      note: exported?.text,
      noteTone: exported?.error ? "error" : "ok",
      control: (
        <>
          <label className="mr-1.5 inline-flex items-center gap-1.5 text-sm text-muted-foreground select-none">
            <input
              type="checkbox"
              checked={pictures}
              onChange={(e) => setPictures(e.target.checked)}
              className="size-3.5 accent-foreground"
            />
            Include pictures
          </label>
          <button
            type="button"
            disabled={count === 0}
            onClick={() =>
              run(
                async () => ((await exportAllChats({ pictures })) ? `Exported ${count} ${count === 1 ? "chat" : "chats"}.` : null),
                setExported,
              )
            }
            className={button}
          >
            Export
          </button>
        </>
      ),
    },
    {
      id: "import",
      label: "Import chats",
      hint: "A Chat export (.zip or .json), or a ChatGPT or Claude data export (the .zip, or its conversations.json). Adds new chats and updates older copies; never deletes.",
      keywords: "chatgpt claude openai restore upload zip conversations",
      note: imported?.text,
      noteTone: imported?.error ? "error" : "ok",
      control: (
        <button type="button" onClick={() => run(importChatsFile, setImported)} className={button}>
          Import…
        </button>
      ),
    },
    ...sync,
  ];
}

/** Where the chats are kept, and how much room they use there. */
function useKeptRow(): RowSpec | null {
  const kind = storageKind();
  const [used, setUsed] = useState<number | null>(null);
  useEffect(() => {
    if (kind === "sqlite") return;
    let live = true;
    void storageEstimate().then((e) => live && e && setUsed(e.usage));
    return () => {
      live = false;
    };
  }, [kind]);
  if (!kind) return null;
  const where = kind === "sqlite" ? "Chats are kept on this Mac" : "Chats are kept in this browser";
  return {
    id: "kept",
    label: used === null ? where : `${where} · ${megabytes(used)} used`,
    hint:
      kind === "localStorage"
        ? "This browser's small storage (about 5 MB): export your chats now and then."
        : undefined,
    keywords: "storage space room database indexeddb sqlite where saved",
  };
}

const megabytes = (bytes: number) =>
  bytes < 100_000 ? "under 0.1 MB" : `${(bytes / 1_000_000).toFixed(bytes < 10_000_000 ? 1 : 0)} MB`;

function appearanceRows(settings: Settings, change: Change): RowSpec[] {
  const themes: { value: Theme; label: string }[] = [
    { value: "system", label: "System" },
    { value: "light", label: "Light" },
    { value: "dark", label: "Dark" },
  ];
  return [
    {
      id: "theme",
      label: "Theme",
      hint: "System follows your computer's light or dark.",
      keywords: "dark mode light colors",
      control: (
        <Segmented<Theme>
          label="Theme"
          value={settings.theme ?? "system"}
          choices={themes}
          onChange={(v) => change({ theme: v }, `Theme set to ${themes.find((t) => t.value === v)!.label}`)}
        />
      ),
    },
    {
      id: "name",
      label: "What should Chat call you?",
      hint: "Your name for the greeting on a new chat. It isn't sent to the model.",
      keywords: "name greeting profile",
      control: (
        <input
          aria-label="Your name"
          value={settings.name ?? ""}
          onChange={(e) => change({ name: e.target.value }, "Name changed")}
          placeholder="Your name"
          autoComplete="given-name"
          className={cn(field, "w-56 max-w-full")}
        />
      ),
    },
  ];
}

// ── Mac app ────────────────────────────────────────────────────────────────────────────────────

type Desktop = Window["chatAppDesktop"];

/** Errors from the app arrive as "Error invoking remote method '…': Error: <message>". */
const plain = (e: unknown) => (e as Error).message.replace(/^.*Error: /, "");

const INSTALL: Partial<Record<ModelServerId, string>> = {
  ollama: "brew install ollama",
  llamacpp: "brew install llama.cpp",
};

function useServers(desktop: Desktop, onChange: () => void): { rows: RowSpec[] } {
  const [servers, setServers] = useState<ModelServer[] | null>(null);
  const [busy, setBusy] = useState<ModelServerId | null>(null);
  const [errors, setErrors] = useState<Partial<Record<ModelServerId, string>>>({});
  const [copied, setCopied] = useState<ModelServerId | null>(null);
  useEffect(() => {
    desktop?.modelServers?.().then(setServers, () => setServers(null));
  }, [desktop]);
  if (!servers?.length) return { rows: [] };

  const act = async (id: ModelServerId, start: boolean) => {
    setBusy(id);
    setErrors((e) => ({ ...e, [id]: undefined }));
    try {
      await (start ? desktop?.startModelServer?.(id) : desktop?.stopModelServer?.(id));
      onChange();
    } catch (e) {
      setErrors((all) => ({ ...all, [id]: plain(e) }));
    } finally {
      setBusy(null);
      setServers((await desktop?.modelServers?.().catch(() => null)) ?? servers);
    }
  };
  const copy = (id: ModelServerId, text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(id);
      setTimeout(() => setCopied((c) => (c === id ? null : c)), 1500);
    });
  };

  return {
    rows: servers.map((s, i) => {
      const host = s.baseUrl.replace(/^https?:\/\//, "").replace(/\/v1\/?$/, "");
      const canStop = s.running && (s.id !== "ollama" || s.startedByApp);
      // llama.cpp needs a model to start with, so it's only watched.
      const canStart = !s.running && s.installed && s.id !== "llamacpp";
      const install = INSTALL[s.id];
      const state =
        busy === s.id
          ? s.running ? "Stopping…" : "Starting…"
          : !s.installed
            ? s.id === "lmstudio" ? "Not installed. Get it from lmstudio.ai." : `Not installed. Install it with ${install}.`
            : s.running
              ? `Running · ${host}${s.id === "ollama" && !s.startedByApp ? " · started outside Chat" : ""}`
              : s.id === "llamacpp"
                ? `Stopped · ${host}. Start it in Terminal: llama-server -m <model>.gguf`
                : `Stopped · ${host}`;
      return {
        id: `server-${s.id}`,
        ...(i === 0 && { sub: "Model servers on this Mac" }),
        label: s.name,
        hint: state,
        keywords: "model servers start stop local mac app",
        note: errors[s.id] && `${s.name} didn't ${canStop ? "stop" : "start"}. ${errors[s.id]}`,
        noteTone: "error" as const,
        control:
          canStart || canStop ? (
            <button type="button" disabled={busy !== null} onClick={() => act(s.id, canStart)} className={button}>
              {canStart ? "Start" : "Stop"}
            </button>
          ) : !s.installed && install ? (
            <button type="button" onClick={() => copy(s.id, install)} className={button}>
              {copied === s.id ? <Check /> : <Copy />} {copied === s.id ? "Copied" : "Copy command"}
            </button>
          ) : undefined,
      };
    }),
  };
}

function useShortcutRows(desktop: Desktop): RowSpec[] {
  // undefined: still asking; null: no shortcut could be registered.
  const [quick, setQuick] = useState<string | null | undefined>(undefined);
  const [finder, setFinder] = useState<boolean | undefined>(undefined);
  const [finderBusy, setFinderBusy] = useState(false);
  const [finderError, setFinderError] = useState<string | null>(null);
  useEffect(() => {
    desktop?.quickEntryShortcut?.().then(setQuick, () => setQuick(null));
    desktop?.finderServices?.().then(setFinder, () => setFinder(undefined));
  }, [desktop]);
  if (!desktop) return [];

  const keys = (label: string, shortcut: string, keywords?: string): RowSpec => ({
    id: `key-${label}`,
    label,
    keywords: `shortcut keyboard ${keywords ?? ""}`,
    control: <Kbd>{shortcut}</Kbd>,
  });
  const rows: RowSpec[] = [];
  if (desktop.quickEntryShortcut && quick !== undefined)
    rows.push({
      id: "quick-entry",
      label: "Quick entry",
      hint: quick
        ? "A small message box over any app; sends to a new chat."
        : "Off: ⌥Space and ⌃⌥Space are both taken by other apps.",
      keywords: "shortcut keyboard option space floating",
      control: quick ? <Kbd>{quick}</Kbd> : undefined,
    });
  rows.push(
    keys("New chat", "⌘N", "⌘⇧O"),
    keys("Search chats", "⌘K", "find"),
    keys("Show or hide the sidebar", "⌘B"),
    keys("Side chat", "⌘;"),
    keys("Settings", "⌘,"),
    keys("Screenshot into the message", "⌘⇧2", "capture screen"),
  );
  if (desktop.setFinderServices && finder !== undefined)
    rows.push({
      id: "finder",
      sub: "Finder",
      label: "Send to Chat",
      hint: finder
        ? "In Finder's Quick Actions and the Services menu. If they don't show, turn them on in System Settings › Keyboard › Keyboard Shortcuts › Services."
        : "Adds Send to Chat (files and folders) and New Chat with Text to Finder's Quick Actions and the Services menu.",
      keywords: "quick actions services right-click",
      note: finderError ?? undefined,
      noteTone: "error",
      control: (
        <button
          type="button"
          disabled={finderBusy}
          className={button}
          onClick={async () => {
            setFinderBusy(true);
            setFinderError(null);
            try {
              setFinder(await desktop.setFinderServices!(!finder));
            } catch (e) {
              setFinderError(plain(e));
            } finally {
              setFinderBusy(false);
            }
          }}
        >
          {finder ? "Remove" : "Add"}
        </button>
      ),
    });
  return rows;
}

/** Dictate anywhere (desktop/lib/dictate-anywhere.mjs): the switch, its keys, and Accessibility. */
function useDictateRows(desktop: Desktop): RowSpec[] {
  const [status, setStatus] = useState<DictateAnywhereStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    desktop?.dictateAnywhere?.().then(setStatus, () => setStatus(null));
    return desktop?.onDictateAnywhereStatus?.(setStatus);
  }, [desktop]);
  if (!desktop?.setDictateAnywhere || !status?.available) return [];

  const toggle = async (on: boolean) => {
    setBusy(true);
    setError(null);
    try {
      setStatus(await desktop.setDictateAnywhere!(on));
    } catch (e) {
      setError(plain(e));
    } finally {
      setBusy(false);
    }
  };
  const keywords = "dictate dictation voice speak microphone type paste anywhere any app right option accessibility";
  const rows: RowSpec[] = [
    {
      id: "dictate-anywhere",
      sub: "Dictate anywhere",
      label: "Dictate anywhere",
      hint: `Hold ${status.shortcut.dictate} in any app and speak; let go and the words are typed where you're typing.`,
      keywords,
      note: error ?? status.problem,
      noteTone: "error",
      control: <Switch label="Dictate anywhere" checked={status.on} disabled={busy} onChange={toggle} />,
    },
  ];
  if (!status.on) return rows;
  rows.push(
    {
      id: "dictate-keys",
      label: "Dictate",
      hint: "A shorter press, or one with another key or a click, does nothing.",
      keywords,
      control: <Kbd>Hold {status.shortcut.dictate}</Kbd>,
    },
    {
      id: "dictate-ask",
      label: "Ask Chat to write",
      hint: "Say what to write. Chat reads the text selected in the app, writes with your model, and types the result.",
      keywords: `${keywords} ask write draft reply shift`,
      control: <Kbd>Hold {status.shortcut.ask}</Kbd>,
    },
    {
      id: "dictate-accessibility",
      label: "Accessibility",
      hint: "Chat Dictation, a small helper inside Chat, needs it to watch the key and type for you.",
      keywords: `${keywords} permission privacy system settings`,
      note:
        status.trusted === null
          ? "Checking…"
          : status.trusted
            ? "Allowed."
            : "Not allowed yet. Turn on Chat Dictation in Privacy & Security › Accessibility.",
      noteTone: status.trusted === false ? "error" : "ok",
      control:
        status.trusted === false && desktop.openAccessibilitySettings ? (
          <button type="button" className={button} onClick={() => void desktop.openAccessibilitySettings!().catch(() => {})}>
            Open System Settings
          </button>
        ) : undefined,
    },
  );
  return rows;
}

function useUpdateRows(desktop: Desktop): RowSpec[] {
  const [check, setCheck] = useState<UpdateCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!desktop?.checkForUpdates) return [];

  const run = async () => {
    setChecking(true);
    setError(null);
    try {
      setCheck(await desktop.checkForUpdates!());
    } catch (e) {
      setError(plain(e));
    } finally {
      setChecking(false);
    }
  };
  const install = async () => {
    setInstalling(true);
    setError(null);
    try {
      await desktop.installUpdate!();
    } catch (e) {
      setError(plain(e));
      setInstalling(false);
    }
  };
  const available = check?.state === "available";
  const note =
    error ??
    (check?.state === "up-to-date"
      ? `Up to date (${check.version ?? desktop.version}).`
      : available
        ? `Version ${check.version} is ready to install. Chat restarts to finish.`
        : check
          ? check.message ?? "Chat couldn't check for updates. Try again in a moment."
          : undefined);
  return [
    {
      id: "version",
      label: `Chat ${desktop.version}`,
      hint: "Updates come from this app's release feed.",
      keywords: "update version release install restart",
      note,
      // Not being able to check ("none-configured") is a failure too, not good news.
      noteTone: error || (check && check.state !== "up-to-date" && check.state !== "available") ? "error" : "ok",
      control: (
        <>
          {available && desktop.installUpdate && (
            <button type="button" onClick={install} disabled={installing} className={button}>
              {installing ? "Installing…" : "Install and restart"}
            </button>
          )}
          <button type="button" onClick={run} disabled={checking || installing} className={button}>
            {checking ? "Checking…" : "Check for updates"}
          </button>
        </>
      ),
    },
  ];
}
