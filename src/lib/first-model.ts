// Finding a model to use when none is chosen: the local servers that answer, and the settings a
// choice makes. The screen is src/components/chat/first-model.tsx.
import { listModels } from "./client";
import { chatModels, type ModelInfo } from "./openai";
import { actions, getState } from "./store";
import { needsModel, PROVIDERS, type Provider, type Settings } from "./types";

/** No model to send to: one is needed and none is chosen. A chosen model whose server is down for
 *  now still counts as set up, as does a server that answers with whatever it has loaded. */
export function needsFirstModel(settings: Pick<Settings, "provider" | "model">) {
  return needsModel(settings) && !settings.model;
}

/** The address, key and model last used with a provider. */
export function savedFor(settings: Settings, id: Provider) {
  return id === settings.provider
    ? { baseUrl: settings.baseUrl, apiKey: settings.apiKey, model: settings.model }
    : settings.providers[id];
}

/** The settings for a choice. The provider left behind keeps its address, key and model, as when
 *  it is changed in Settings. */
export function chosenSettings(
  settings: Settings,
  provider: Provider,
  choice: { baseUrl: string; apiKey: string; model: string },
): Partial<Settings> {
  const providers =
    provider === settings.provider
      ? settings.providers
      : { ...settings.providers, [settings.provider]: savedFor(settings, settings.provider) };
  return { provider, ...choice, providers };
}

/** What was typed as a server's address, completed: "localhost:9000" is http://localhost:9000/v1.
 *  Null if it isn't a web address. */
export function addressFrom(typed: string): string | null {
  let text = typed.trim();
  if (!text || /\s/.test(text)) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    const nearby = /^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[|[^/:.]+(:|\/|$)|[^/:]+\.local(:|\/|$))/i;
    text = `${nearby.test(text) ? "http" : "https"}://${text}`;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.pathname === "/") url.pathname = "/v1";
  return url.toString().replace(/\/+$/, "");
}

/** The models to offer: ones a chat can use, those in memory first. */
export function offered(models: ModelInfo[]) {
  return [...chatModels(models)].sort((a, b) => Number(Boolean(b.loaded)) - Number(Boolean(a.loaded)));
}

export type FoundServer = { id: Provider; name: string; baseUrl: string; models: ModelInfo[] };

/** Gives up on a port that takes the connection and never answers. */
export function within<T>(ms: number, promise: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** The local servers that answer now, each at the address last used for it, in PROVIDERS order. */
export async function scanLocal(
  settings: Settings,
  list: (s: Settings) => Promise<ModelInfo[]> = listModels,
  timeout = 4000,
): Promise<FoundServer[]> {
  const found = await Promise.all(
    PROVIDERS.filter((p) => p.local).map(async (p): Promise<FoundServer | null> => {
      const saved = savedFor(settings, p.id);
      const baseUrl = saved?.baseUrl || p.baseUrl;
      try {
        const models = await within(timeout, list({ ...settings, provider: p.id, baseUrl, apiKey: saved?.apiKey ?? "" }));
        return { id: p.id, name: p.name, baseUrl, models: offered(models) };
      } catch {
        return null;
      }
    }),
  );
  return found.filter((f) => f !== null);
}

let firstRunning: Promise<void> | undefined;

/** The first run on this computer (nothing saved yet), where requests can be forwarded: takes the
 *  first local server with a model. Runs once; call it as the page starts, before anything saves. */
export function firstRun(proxy: () => Promise<boolean>): Promise<void> {
  firstRunning ??= (async () => {
    const fresh = !localStorage.getItem("chat-app:settings");
    if (!fresh || !(await proxy())) return;
    const server = (await scanLocal(getState().settings)).find((s) => s.models.length);
    const now = getState().settings;
    // The person may have chosen one while this looked.
    if (server && needsFirstModel(now))
      actions.setSettings({ provider: server.id, baseUrl: server.baseUrl, model: server.models[0].id });
  })().catch(() => {});
  return firstRunning;
}
