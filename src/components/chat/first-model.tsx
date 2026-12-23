"use client";
// Shown in place of an answer while there is no model to send to: the local servers that answered,
// with their models, then the providers, each asking for the one thing it needs. The message box
// stays as it is, and choosing here never sends.
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { ChevronRight, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { hasProxy, listModels, viaServer } from "@/lib/client";
import {
  addressFrom,
  chosenSettings,
  firstRun,
  offered,
  savedFor,
  scanLocal,
  within,
  type FoundServer,
} from "@/lib/first-model";
import { bridgeText, checkProblem, KEY_IN_BROWSER, KEY_IN_KEYCHAIN, noLocalServer, noModelsOn } from "@/lib/messages";
import type { ModelInfo } from "@/lib/openai";
import { actions, getState, keysInKeychain, useStore } from "@/lib/store";
import { ANTHROPIC_DEFAULT_MODEL, inferProvider, providerInfo, type Provider } from "@/lib/types";
import { cn } from "@/lib/utils";
import type { ModelServer } from "../../../desktop/bridge";
import { defaultModel } from "./model-picker";
import { focusComposer } from "./composer";
import { needsFirstModel } from "@/lib/types";

type Choice = { provider: Provider; baseUrl: string; apiKey: string; model: string };

/** Longer lists than this get a field to search them. */
const SHORT_LIST = 6;

const row =
  "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring/50";

type Props = {
  /** Changes each time a send was refused for want of a model: says so, and moves focus here. */
  nudge?: object | null;
  onChosen?: () => void;
  /** Under the message box at the foot of a chat, it scrolls within this height. */
  className?: string;
};

/** Nothing at all for someone with a model, and nothing until it's known that there's none. */
export function FirstModel(props: Props) {
  const { settings, loaded } = useStore();
  if (!loaded || !needsFirstModel(settings)) return null;
  return <Choose {...props} />;
}

function Choose({ nudge, onChosen, className }: Props) {
  const [found, setFound] = useState<FoundServer[] | null>(null);
  const [looking, setLooking] = useState(false);
  // Installed but not running (desktop): the app can start these.
  const [stopped, setStopped] = useState<ModelServer[]>([]);
  const [startProblem, setStartProblem] = useState<string | null>(null);
  const [origin, setOrigin] = useState<string | undefined>();
  const [open, setOpen] = useState<Provider | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const live = useRef(true);

  const look = useCallback(async () => {
    setLooking(true);
    const settings = getState().settings;
    const [servers, forwarded] = await Promise.all([scanLocal(settings), viaServer(settings)]);
    const off = servers.length
      ? []
      : ((await window.chatAppDesktop?.modelServers?.().catch(() => null)) ?? []).filter(
          (s) => s.installed && !s.running && s.id !== "llamacpp",
        );
    if (!live.current) return;
    setStopped(off);
    setOrigin(forwarded ? undefined : window.location.origin);
    setFound(servers);
    setLooking(false);
  }, []);

  useEffect(() => {
    live.current = true;
    void (async () => {
      // The first run may be about to choose one, and so may a model already in the chosen
      // server's memory: wait, so neither case sees this screen come and go.
      await firstRun(hasProxy);
      const asked = getState().settings;
      if (!live.current || !needsFirstModel(asked)) return;
      if (providerInfo(asked.provider).local) {
        const model = await within(4000, defaultModel(asked)).catch(() => null);
        const now = getState().settings;
        if (model && now.provider === asked.provider && now.baseUrl === asked.baseUrl && !now.model)
          return actions.setSettings({ model });
      }
      if (live.current) await look();
    })();
    return () => {
      live.current = false;
    };
  }, [look]);

  const shown = found !== null;
  // Someone who went to start a server comes back to see it.
  useEffect(() => {
    if (!shown) return;
    const again = () => void look();
    window.addEventListener("focus", again);
    return () => window.removeEventListener("focus", again);
  }, [shown, look]);

  useEffect(() => {
    if (!nudge || !shown) return;
    const first = ref.current?.querySelector<HTMLElement>("input, button");
    first?.focus();
    ref.current?.scrollIntoView({ block: "nearest" });
  }, [nudge, shown]);

  if (!found) return null;

  const choose = (choice: Choice) => {
    const { provider, ...rest } = choice;
    actions.setSettings(chosenSettings(getState().settings, provider, rest));
    onChosen?.();
    // Back to the words, one press from sending.
    requestAnimationFrame(() => focusComposer());
  };

  const start = async (server: ModelServer) => {
    setStartProblem(null);
    setLooking(true);
    try {
      await window.chatAppDesktop?.startModelServer?.(server.id);
    } catch (e) {
      setStartProblem(`${server.name} didn't start. ${bridgeText(e)}`);
    }
    await look();
  };

  return (
    <section ref={ref} data-first-model aria-label="Choose a model" className={cn("mt-4 w-full px-1 text-sm", className)}>
      <p role="status" className={cn("px-2 pb-2", nudge ? "text-foreground" : "text-muted-foreground")}>
        {nudge ? "Choose a model to send this. Your message stays in the box." : "Choose a model to start."}
      </p>

      {found.map((server) => (
        <div key={server.id} className="pb-2">
          <h2 className="px-2 py-1 text-xs font-medium text-faint">{server.name} · on this computer</h2>
          {server.models.length ? (
            <Models
              label={`Models on ${server.name}`}
              models={server.models}
              onPick={(model) =>
                choose({
                  provider: server.id,
                  baseUrl: server.baseUrl,
                  apiKey: savedFor(getState().settings, server.id)?.apiKey ?? "",
                  model,
                })
              }
            />
          ) : (
            <p className="px-2 text-muted-foreground">{noModelsOn(server.id, server.name)}</p>
          )}
        </div>
      ))}

      {!found.length && (
        <p className="px-2 pb-1 text-muted-foreground">
          {stopped.length
            ? `${stopped.map((s) => s.name).join(" and ")} ${stopped.length > 1 ? "are" : "is"} installed but not running.`
            : noLocalServer(origin)}
        </p>
      )}
      {startProblem && (
        <p role="alert" className="px-2 pb-1 break-words text-destructive">
          {startProblem}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 px-2 pt-1 pb-3">
        {stopped.map((s) => (
          <Button key={s.id} variant="outline" size="sm" disabled={looking} onClick={() => void start(s)}>
            Start {s.name}
          </Button>
        ))}
        <Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" disabled={looking} onClick={() => void look()}>
          {looking && <LoaderCircle className="animate-spin" />}
          {looking ? "Looking…" : "Look again"}
        </Button>
      </div>

      <h2 className="border-t border-foreground/8 px-2 pt-3 pb-1 text-xs font-medium text-faint">Or use another provider</h2>
      <ul>
        {(["openai", "openrouter", "anthropic", "custom"] as const).map((id) => (
          <Connect key={id} id={id} open={open === id} onOpen={(o) => setOpen(o ? id : null)} onChoose={choose} />
        ))}
      </ul>
    </section>
  );
}

/** One provider: its name, and once opened the key or address it needs, checked, then its models. */
function Connect({
  id,
  open,
  onOpen,
  onChoose,
}: {
  id: Provider;
  open: boolean;
  onOpen: (open: boolean) => void;
  onChoose: (choice: Choice) => void;
}) {
  const info = providerInfo(id);
  const custom = id === "custom";
  const name = custom ? "Another server" : info.name;
  const [address, setAddress] = useState(() => (custom ? (savedFor(getState().settings, id)?.baseUrl ?? "") : info.baseUrl));
  const [key, setKey] = useState(() => savedFor(getState().settings, id)?.apiKey ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // What checked out, with its models; typing again puts it away.
  const [checked, setChecked] = useState<(Omit<Choice, "model"> & { models: ModelInfo[] }) | null>(null);
  const request = useRef(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useId();
  const note = useId();

  const edited = (set: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    set(e.target.value);
    request.current++;
    setBusy(false);
    setProblem(null);
    setChecked(null);
  };

  const check = async (e: React.FormEvent) => {
    e.preventDefault();
    const apiKey = key.trim();
    const baseUrl = custom ? addressFrom(address) : info.baseUrl;
    if (!baseUrl) return setProblem("Type the server's address, like http://localhost:8000/v1.");
    if (!custom && !apiKey) return setProblem(`Paste your ${info.name} API key first.`);
    // An address can turn out to be one of the known kinds.
    const provider = custom ? inferProvider(baseUrl) : id;
    const settings = { ...getState().settings, provider, baseUrl, apiKey };
    const mine = ++request.current;
    setBusy(true);
    setProblem(null);
    setChecked(null);
    try {
      const models = offered(await within(15000, listModels(settings)));
      if (mine !== request.current) return;
      if (!models.length) setProblem("That works, but there are no chat models there.");
      else {
        if (provider === "anthropic")
          models.sort((a, b) => Number(b.id === ANTHROPIC_DEFAULT_MODEL) - Number(a.id === ANTHROPIC_DEFAULT_MODEL));
        setChecked({ provider, baseUrl, apiKey, models });
      }
    } catch (err) {
      const message = (err as Error).message;
      const browser = !(await viaServer(settings));
      if (mine !== request.current) return;
      setProblem(
        message === "timed out"
          ? "That took too long to answer. Try again in a moment."
          : checkProblem(message, { name: info.name, custom, baseUrl, hasKey: Boolean(apiKey), browser }),
      );
    }
    setBusy(false);
  };

  return (
    <li>
      <button
        ref={trigger}
        type="button"
        aria-expanded={open}
        aria-controls={open ? panel : undefined}
        onClick={() => onOpen(!open)}
        className={row}
      >
        <ChevronRight className={cn("size-3.5 shrink-0 text-faint transition-transform", open && "rotate-90")} />
        <span>{name}</span>
        <span className="ml-auto text-faint">{custom ? "Address" : "API key"}</span>
      </button>
      {open && (
        <div
          id={panel}
          className="pt-1 pr-2 pb-3 pl-[30px]"
          onKeyDown={(e) => {
            if (e.key !== "Escape" || e.defaultPrevented) return;
            onOpen(false);
            trigger.current?.focus();
          }}
        >
          <form onSubmit={check} className="flex flex-wrap items-center gap-2">
            {custom && (
              <Input
                autoFocus
                aria-label="Server address"
                value={address}
                onChange={edited((typed) => {
                  setAddress(typed);
                  // A saved key belongs to the address it was saved with: never send it elsewhere.
                  if (key && key === savedFor(getState().settings, id)?.apiKey) setKey("");
                })}
                placeholder="http://localhost:8000/v1"
                spellCheck={false}
                autoComplete="off"
                className="basis-full font-mono"
              />
            )}
            <Input
              autoFocus={!custom}
              type="password"
              aria-label={`${custom ? "Server" : info.name} API key`}
              aria-describedby={note}
              value={key}
              onChange={edited(setKey)}
              placeholder={id === "anthropic" ? "sk-ant-…" : id === "openai" ? "sk-…" : id === "openrouter" ? "sk-or-…" : "API key, if it asks for one"}
              autoComplete="off"
              className="min-w-40 flex-1"
            />
            <Button type="submit" variant="outline" disabled={busy}>
              {busy && <LoaderCircle className="animate-spin" />}
              {busy ? "Checking…" : "Check"}
            </Button>
          </form>
          <p id={note} className="pt-1.5 text-xs text-faint">
            {keysInKeychain() ? KEY_IN_KEYCHAIN : KEY_IN_BROWSER}
          </p>
          {problem && (
            <p role="alert" className="pt-1.5 break-words text-destructive">
              {problem}
            </p>
          )}
          {checked && (
            <div className="pt-2">
              <Models
                autoFocus
                label={`Models from ${name}`}
                models={checked.models}
                onPick={(model) => onChoose({ provider: checked.provider, baseUrl: checked.baseUrl, apiKey: checked.apiKey, model })}
              />
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/** A server's models, one press to choose. A long list is searched: type, arrows, Return. */
function Models({
  models,
  label,
  onPick,
  autoFocus,
}: {
  models: ModelInfo[];
  label: string;
  onPick: (id: string) => void;
  autoFocus?: boolean;
}) {
  const name = (m: ModelInfo) => m.name ?? m.id;
  const inMemory = (m: ModelInfo) => m.loaded && <span className="ml-auto shrink-0 text-xs text-faint">in memory</span>;
  if (models.length <= SHORT_LIST)
    return (
      <ul aria-label={label}>
        {models.map((m, i) => (
          <li key={m.id}>
            <button type="button" autoFocus={autoFocus && i === 0} onClick={() => onPick(m.id)} className={row}>
              <span className="min-w-0 truncate">{name(m)}</span>
              {inMemory(m)}
            </button>
          </li>
        ))}
      </ul>
    );
  return (
    <Combobox.Root<ModelInfo>
      inline
      open
      items={models}
      value={null}
      onValueChange={(m) => m && onPick(m.id)}
      itemToStringLabel={name}
      filter={(m, query) => {
        const text = `${m.id} ${m.name ?? ""}`.toLowerCase();
        return query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
      }}
      autoHighlight
    >
      <Combobox.Input
        autoFocus={autoFocus}
        aria-label={`Search: ${label}`}
        placeholder={`Search ${models.length} models`}
        render={<Input />}
      />
      <Combobox.Empty className="px-2 py-1.5 text-muted-foreground empty:hidden">No models match.</Combobox.Empty>
      <Combobox.List aria-label={label} className="mt-1 max-h-44 overflow-y-auto overscroll-contain scroll-py-1">
        {(m: ModelInfo) => (
          <Combobox.Item
            key={m.id}
            value={m}
            className="flex cursor-default items-center gap-2 rounded-lg px-2 py-1.5 outline-none select-none data-highlighted:bg-accent data-highlighted:text-accent-foreground"
          >
            <span className="min-w-0 truncate">{name(m)}</span>
            {inMemory(m)}
          </Combobox.Item>
        )}
      </Combobox.List>
    </Combobox.Root>
  );
}
