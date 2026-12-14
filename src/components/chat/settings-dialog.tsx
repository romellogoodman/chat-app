"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { listModels } from "@/lib/client";
import { exportAllChats, importChatsFile } from "@/lib/files";
import { PROMPT_PRESETS } from "@/lib/prompts";
import { chatModels, type ModelInfo } from "@/lib/openai";
import { actions, keysInKeychain, useChatList } from "@/lib/store";
import {
  ANTHROPIC_DEFAULT_MODEL,
  PROVIDERS,
  needsModel,
  providerInfo,
  type Connection,
  type Interactive,
  type Provider,
  type Settings,
} from "@/lib/types";
import { cn } from "@/lib/utils";
import type { ModelServer, ModelServerId } from "../../../desktop/bridge";

export function SettingsDialog({
  open,
  onOpenChange,
  settings,
  proxy,
  startImport,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: Settings;
  proxy: boolean;
  /** Opened from File › Import Chats…: ask for the file as the dialog opens. */
  startImport?: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg" data-agent-hidden>
        {/* Mounted only while open, so each opening starts from the saved settings. */}
        <SettingsForm
          settings={settings}
          proxy={proxy}
          startImport={startImport}
          onDone={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

const chip =
  "rounded-lg border px-3 py-1 text-sm hover:bg-foreground/5 disabled:opacity-40";
const chipOn = "border-foreground/30 bg-foreground/6";

function SettingsForm({
  settings,
  proxy,
  startImport,
  onDone,
}: {
  settings: Settings;
  proxy: boolean;
  startImport?: boolean;
  onDone: () => void;
}) {
  const [draft, setDraft] = useState(settings);
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [editUrl, setEditUrl] = useState(false);
  const request = useRef(0);

  const info = providerInfo(draft.provider);
  const optional = !needsModel(draft);
  const patch = (p: Partial<Settings>) => setDraft((d) => ({ ...d, ...p }));

  // Asks the server in the form (not the saved one) for its models; the newest request wins.
  const load = useCallback((target: Settings) => {
    const id = ++request.current;
    (target.baseUrl
      ? listModels(target)
      : Promise.reject(new Error("Enter the server's URL to list its models."))
    )
      .then((list) => {
        if (id !== request.current) return;
        const chat = chatModels(list);
        setModels(chat);
        setError(null);
        // Where a model is required and none is chosen, start with the first chat model.
        setDraft((d) =>
          d.model || !chat.length || !needsModel(d) ? d : { ...d, model: chat[0].id },
        );
      })
      .catch((e) => {
        if (id !== request.current) return;
        setModels(null);
        setError((e as Error).message);
      })
      .finally(() => id === request.current && setLoading(false));
  }, []);

  const reload = (target = draft) => {
    setLoading(true);
    load(target);
  };

  useEffect(() => load(settings), [load, settings]);

  const chooseProvider = (id: Provider) => {
    if (id === draft.provider) return;
    // Remember this provider's address, key and model, and bring back the other's.
    const providers = {
      ...draft.providers,
      [draft.provider]: {
        baseUrl: draft.baseUrl,
        apiKey: draft.apiKey,
        model: draft.model,
      },
    };
    const saved = providers[id];
    const next: Settings = {
      ...draft,
      provider: id,
      providers,
      baseUrl: saved?.baseUrl || providerInfo(id).baseUrl,
      apiKey: saved?.apiKey ?? "",
      model: saved?.model ?? (id === "anthropic" ? ANTHROPIC_DEFAULT_MODEL : ""),
    };
    setDraft(next);
    setModels(null);
    setEditUrl(false);
    reload(next);
  };

  const preset = PROMPT_PRESETS.find((p) => p.id === draft.promptId);
  const choosePrompt = (id: string) => {
    const picked = PROMPT_PRESETS.find((p) => p.id === id);
    if (picked) return patch({ promptId: id, systemPrompt: picked.text });
    // Custom starts from what it held before, or from the preset you were on.
    const text = draft.customPrompt || preset?.text || draft.systemPrompt;
    patch({ promptId: "custom", systemPrompt: text, customPrompt: text });
  };

  const save = () => {
    actions.setSettings({ ...draft, baseUrl: draft.baseUrl.trim() });
    onDone();
  };

  const connections: { value: Connection; label: string }[] = [
    { value: "auto", label: "Automatic" },
    { value: "server", label: "Through this app" },
    { value: "browser", label: "From the browser" },
  ];

  const interactiveModes: { value: Interactive; label: string }[] = [
    { value: "off", label: "Off" },
    { value: "tools", label: "Tools" },
    { value: "json", label: "Inline JSON" },
  ];
  const interactiveHint =
    draft.interactive === "off"
      ? "Replies are text. Turn this on to let the model show variants, choices, charts and checklists in its reply."
      : draft.interactive === "tools"
        ? draft.provider === "anthropic"
          ? "Claude gets the widgets as inline JSON here, since this app talks to it without tools."
          : "The model shows widgets by calling tools. Needs a model that calls tools well, like Qwen or Gemma 4."
        : "The model writes each widget as a block of JSON in its text. Works with models that call tools poorly.";

  const savedWhere = keysInKeychain()
    ? "Saved encrypted, with a key in your Mac's Keychain."
    : "Saved in this browser.";
  const keyHint =
    draft.provider === "anthropic" && proxy
      ? `${savedWhere} Leave it empty to use this computer's ANTHROPIC_API_KEY or ant auth login.`
      : savedWhere;

  return (
    <>
      <DialogHeader>
        <DialogTitle>Settings</DialogTitle>
        <DialogDescription>
          Chat with a model on your computer, or with OpenAI or Claude.
        </DialogDescription>
      </DialogHeader>

      <div className="grid gap-5">
        <div className="grid gap-2">
          <Label id="provider-label">Provider</Label>
          <div
            role="radiogroup"
            aria-labelledby="provider-label"
            className="flex flex-wrap gap-1.5"
          >
            {PROVIDERS.map((p) => (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={draft.provider === p.id}
                onClick={() => chooseProvider(p.id)}
                className={cn(chip, draft.provider === p.id && chipOn)}
              >
                {p.name}
              </button>
            ))}
          </div>
          {info.local && !editUrl && (
            <p className="text-xs text-muted-foreground">
              {draft.baseUrl}{" "}
              <button
                type="button"
                onClick={() => setEditUrl(true)}
                className="underline underline-offset-2 hover:text-foreground"
              >
                Change address
              </button>
            </p>
          )}
        </div>

        {info.local && <ModelServers onChange={() => reload()} />}

        {(draft.provider === "custom" || (info.local && editUrl)) && (
          <div className="grid gap-2">
            <Label htmlFor="baseUrl">Server URL</Label>
            <Input
              id="baseUrl"
              value={draft.baseUrl}
              onChange={(e) => patch({ baseUrl: e.target.value })}
              onBlur={() => reload({ ...draft, baseUrl: draft.baseUrl.trim() })}
              placeholder={info.baseUrl || "http://localhost:8000/v1"}
              spellCheck={false}
              autoFocus={info.local}
            />
            {draft.provider === "custom" && (
              <p className="text-xs text-muted-foreground">
                Any server that speaks the OpenAI API, ending in /v1.
              </p>
            )}
          </div>
        )}

        {info.apiKey && (
          <div className="grid gap-2">
            <Label htmlFor="apiKey">API key</Label>
            <Input
              id="apiKey"
              type="password"
              value={draft.apiKey}
              onChange={(e) => patch({ apiKey: e.target.value })}
              onBlur={() => reload()}
              placeholder={
                draft.provider === "anthropic"
                  ? "sk-ant-…"
                  : draft.provider === "openai"
                    ? "sk-…"
                    : "Optional"
              }
              autoComplete="off"
            />
            <p className="text-xs text-muted-foreground">{keyHint}</p>
          </div>
        )}

        <div className="grid gap-2">
          <div className="flex items-center justify-between">
            <Label>Model</Label>
            <button
              type="button"
              onClick={() => reload()}
              disabled={loading}
              aria-label="Reload models"
              className="flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs text-muted-foreground hover:bg-foreground/6 hover:text-foreground disabled:opacity-60"
            >
              <RotateCw className={cn("size-3.5", loading && "animate-spin")} />
              Reload
            </button>
          </div>
          {(optional || (models && models.length > 0)) && (
            <div
              role="listbox"
              aria-label="Models"
              className="max-h-48 overflow-y-auto rounded-lg border p-1"
            >
              {optional && (
                <ModelOption
                  selected={!draft.model}
                  onSelect={() => patch({ model: "" })}
                  label="Loaded model"
                  detail={`Whatever is loaded in ${info.name}`}
                />
              )}
              {models?.map((m) => (
                <ModelOption
                  key={m.id}
                  selected={draft.model === m.id}
                  onSelect={() => patch({ model: m.id })}
                  label={m.name ?? m.id}
                  detail={m.name ? m.id : undefined}
                />
              ))}
            </div>
          )}
          {models?.length === 0 && !optional && (
            <p className="text-sm text-muted-foreground">
              This server has no models loaded.
            </p>
          )}
          {error && (
            <p className="text-sm break-words text-destructive">{error}</p>
          )}
          {(error || models?.length === 0 || (!models && !loading)) &&
            !optional && (
              <Input
                aria-label="Model id"
                value={draft.model}
                onChange={(e) => patch({ model: e.target.value })}
                placeholder="Or type a model id"
                spellCheck={false}
              />
            )}
        </div>

        <div className="grid gap-2">
          <Label id="prompt-label">System prompt</Label>
          <div
            role="radiogroup"
            aria-label="System prompt"
            className="flex flex-wrap gap-1.5"
          >
            {[...PROMPT_PRESETS, { id: "custom", name: "Custom" }].map((p) => (
              <button
                key={p.id}
                type="button"
                role="radio"
                aria-checked={draft.promptId === p.id}
                onClick={() => choosePrompt(p.id)}
                className={cn(chip, draft.promptId === p.id && chipOn)}
              >
                {p.name}
              </button>
            ))}
          </div>
          {preset ? (
            <p className="text-xs text-muted-foreground">{preset.about}</p>
          ) : (
            <>
              <Textarea
                id="system"
                aria-labelledby="prompt-label"
                value={draft.systemPrompt}
                onChange={(e) =>
                  patch({
                    systemPrompt: e.target.value,
                    customPrompt: e.target.value,
                  })
                }
                placeholder="Leave empty for no system prompt"
                rows={5}
              />
              <p className="text-xs text-muted-foreground">
                {"{{date}}"} and {"{{model}}"} are filled in when you send.
              </p>
            </>
          )}
        </div>

        <div className="grid gap-2">
          <Label id="interactive-label">Interactive replies</Label>
          <div
            role="radiogroup"
            aria-labelledby="interactive-label"
            className="flex flex-wrap gap-1.5"
          >
            {interactiveModes.map((m) => (
              <button
                key={m.value}
                type="button"
                role="radio"
                aria-checked={draft.interactive === m.value}
                onClick={() => patch({ interactive: m.value })}
                className={cn(chip, draft.interactive === m.value && chipOn)}
              >
                {m.label}
              </button>
            ))}
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {interactiveHint}
          </p>
        </div>

        <div className="grid gap-2">
          <Label>Send requests</Label>
          <div className="flex flex-wrap gap-1.5">
            {connections.map((c) => (
              <button
                key={c.value}
                type="button"
                disabled={c.value === "server" && !proxy}
                onClick={() => patch({ connection: c.value })}
                className={cn(chip, draft.connection === c.value && chipOn)}
              >
                {c.label}
              </button>
            ))}
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {proxy
              ? "Automatic sends requests through this app, so local servers work with no extra setup."
              : "This hosted page can't forward requests, so your browser calls the server directly. For Ollama, start it with OLLAMA_ORIGINS set to this site; in LM Studio, turn on CORS."}
          </p>
        </div>
        <ChatsSection startImport={startImport} />
        <UpdatesSection />
      </div>

      <DialogFooter>
        <Button onClick={save}>Save</Button>
      </DialogFooter>
    </>
  );
}

/** Desktop only: Ollama's and LM Studio's servers on this Mac, with Start and Stop. They act at
 *  once, apart from Save. */
function ModelServers({ onChange }: { onChange: () => void }) {
  const [servers, setServers] = useState<ModelServer[] | null>(null);
  const [busy, setBusy] = useState<ModelServerId | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () =>
    (window.chatAppDesktop?.modelServers?.() ?? Promise.resolve(null))
      .catch(() => null)
      .then((list) => setServers(list ?? null));
  useEffect(() => {
    window.chatAppDesktop
      ?.modelServers?.()
      .then(setServers)
      .catch(() => setServers(null));
  }, []);

  const act = async (id: ModelServerId, start: boolean) => {
    const desktop = window.chatAppDesktop;
    setBusy(id);
    setError(null);
    try {
      await (start ? desktop?.startModelServer?.(id) : desktop?.stopModelServer?.(id));
      onChange();
    } catch (e) {
      // Errors from the app arrive as "Error invoking remote method '…': Error: <message>".
      setError((e as Error).message.replace(/^.*Error: /, ""));
    } finally {
      setBusy(null);
      await refresh();
    }
  };

  if (!servers?.length) return null;
  return (
    <div className="grid gap-2">
      <Label>Model servers</Label>
      <div className="grid gap-1">
        {servers.map((s) => {
          // Ollama stops only when this app started it.
          const canStop = s.running && (s.id !== "ollama" || s.startedByApp);
          const canStart = !s.running && s.installed;
          return (
            <div key={s.id} className="flex items-center gap-2 text-sm">
              <span>{s.name}</span>
              <span className="text-xs text-muted-foreground">
                {busy === s.id
                  ? s.running
                    ? "Stopping…"
                    : "Starting…"
                  : !s.installed
                    ? "Not installed"
                    : s.running
                      ? "Running"
                      : "Stopped"}
              </span>
              {(canStart || canStop) && (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => act(s.id, canStart)}
                  className={cn(chip, "ml-auto py-0.5 text-xs")}
                >
                  {canStart ? "Start" : "Stop"}
                </button>
              )}
            </div>
          );
        })}
      </div>
      {error && <p className="text-xs break-words text-destructive">{error}</p>}
    </div>
  );
}

/** Desktop only: the app's version and Check for Updates, the quick entry shortcut, and Finder's
 *  Send to Chat. */
function UpdatesSection() {
  const [desktop] = useState(() => window.chatAppDesktop);
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);
  const [checking, setChecking] = useState(false);
  // undefined: still asking; null: no shortcut could be registered.
  const [shortcut, setShortcut] = useState<string | null | undefined>(undefined);
  const [finder, setFinder] = useState<boolean | undefined>(undefined);
  const [finderBusy, setFinderBusy] = useState(false);
  const [finderError, setFinderError] = useState<string | null>(null);
  useEffect(() => {
    desktop?.quickEntryShortcut?.().then(setShortcut, () => setShortcut(null));
    desktop?.finderServices?.().then(setFinder, () => setFinder(undefined));
  }, [desktop]);
  if (!desktop?.checkForUpdates) return null;

  const toggleFinder = async () => {
    setFinderBusy(true);
    setFinderError(null);
    try {
      setFinder(await desktop.setFinderServices!(!finder));
    } catch (e) {
      setFinderError((e as Error).message.replace(/^.*Error: /, ""));
    } finally {
      setFinderBusy(false);
    }
  };

  const check = async () => {
    setChecking(true);
    setStatus(null);
    try {
      const r = await desktop.checkForUpdates!();
      setStatus(
        r.state === "up-to-date"
          ? { text: `Up to date (${r.version ?? desktop.version}).` }
          : r.state === "available"
            ? { text: `Version ${r.version} is available: choose Check for Updates… in the app menu to install it.` }
            : { text: r.message ?? "Couldn't check for updates.", error: r.state === "error" },
      );
    } catch (e) {
      setStatus({ text: (e as Error).message, error: true });
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="grid gap-2">
      <Label>App</Label>
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="pr-1.5 text-sm">Version {desktop.version}</span>
        <button type="button" onClick={check} disabled={checking} className={chip}>
          {checking ? "Checking…" : "Check for updates"}
        </button>
      </div>
      {shortcut !== undefined && desktop.quickEntryShortcut && (
        <p className="text-sm">
          Quick entry{" "}
          {shortcut ? (
            <kbd className="rounded-md bg-foreground/6 px-1.5 py-0.5 font-sans text-xs">{shortcut}</kbd>
          ) : (
            <span className="text-xs text-muted-foreground">off: ⌥Space and ⌃⌥Space are both taken by other apps</span>
          )}
        </p>
      )}
      {finder !== undefined && desktop.setFinderServices && (
        <div className="grid gap-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="pr-1.5 text-sm">Send to Chat in Finder</span>
            <button type="button" onClick={toggleFinder} disabled={finderBusy} className={chip}>
              {finder ? "Remove" : "Add"}
            </button>
          </div>
          <p className={cn("text-xs leading-relaxed text-muted-foreground", finderError && "text-destructive")}>
            {finderError ??
              (finder
                ? "Right-click files, folders or selected text › Quick Actions or Services › Send to Chat / New Chat with Text. If they don't show, turn them on in System Settings › Keyboard › Keyboard Shortcuts › Services."
                : "Adds Send to Chat (files and folders) and New Chat with Text to Finder's Quick Actions and the Services menu.")}
          </p>
        </div>
      )}
      {status && (
        <p
          role={status.error ? "alert" : "status"}
          className={cn("text-xs leading-relaxed break-words text-muted-foreground", status.error && "text-destructive")}
        >
          {status.text}
        </p>
      )}
    </div>
  );
}

/** Export and import: they act at once, apart from Save. */
function ChatsSection({ startImport }: { startImport?: boolean }) {
  const count = useChatList().length;
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null);

  const run = (task: () => Promise<string | null>) =>
    task().then(
      (text) => setStatus(text ? { text } : null),
      (e) => setStatus({ text: (e as Error).message, error: true }),
    );

  const exportAll = () =>
    run(async () =>
      (await exportAllChats())
        ? `Exported ${count} ${count === 1 ? "chat" : "chats"}.`
        : null,
    );

  const importFile = () => run(importChatsFile);

  const started = useRef(false);
  useEffect(() => {
    if (!startImport || started.current) return;
    started.current = true;
    void run(importChatsFile);
  }, [startImport]);

  return (
    <div className="grid gap-2">
      <Label>Chats</Label>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={exportAll}
          disabled={count === 0}
          className={chip}
        >
          Export all
        </button>
        <button type="button" onClick={importFile} className={chip}>
          Import…
        </button>
      </div>
      <p
        role={status?.error ? "alert" : "status"}
        className={cn(
          "text-xs leading-relaxed text-muted-foreground",
          status?.error && "text-destructive",
        )}
      >
        {status?.text ??
          "One file with every chat, pictures and widgets included; your API key isn't in it. Import also takes a ChatGPT or Claude data export (the .zip, or its conversations.json). Importing adds new chats and updates older copies, and never deletes any."}
      </p>
    </div>
  );
}

function ModelOption({
  selected,
  onSelect,
  label,
  detail,
}: {
  selected: boolean;
  onSelect: () => void;
  label: string;
  detail?: string;
}) {
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      onClick={onSelect}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-foreground/5",
        selected && "bg-foreground/6",
      )}
    >
      <span className="truncate">{label}</span>
      {detail && (
        <span className="truncate text-xs text-muted-foreground">{detail}</span>
      )}
      {selected && <Check className="ml-auto size-4 shrink-0" />}
    </button>
  );
}
