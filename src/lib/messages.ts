// The words for problems that are told in more than one place, so each reads the same wherever it
// shows: under a reply, under the message box, in the model menu and in Settings. Plain words, what
// happened and what to do next; a server's own words come after, as "The server said: …".
// Shared by the page and the /api routes: nothing here touches the browser or the store.

export const NO_MODEL = "Choose a model first, from the model menu in the message box.";
export const NO_ANTHROPIC_KEY = "Add your Anthropic API key in Settings › Model.";
export const NO_ADDRESS = "Add the model server's address in Settings › Model.";
export const BAD_ADDRESS = "The model server's address isn't a web address. Fix it in Settings › Model: it starts with http:// or https://.";
export const NO_PROXY = "This copy of Chat can't forward requests to a model server. In Settings › Model, set Send requests to From the browser.";
export const APP_SERVER_DOWN = "Chat's own server isn't answering. Reload the window, or restart Chat.";

/** A server's own words, on one line and cut to a sensible length. */
export function clip(text: string, max = 300) {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max).trimEnd()}…` : one;
}

/** A plain sentence, then the server's words when it gave any. */
export function withSaid(plain: string, said?: string | null) {
  const words = said ? clip(said) : "";
  return words ? `${plain} The server said: ${words}` : plain;
}

/** A plain sentence, then a tool's raw text on its own line. */
export function withDetails(plain: string, raw?: string | null, max = 600) {
  const text = String(raw ?? "").trim();
  if (!text) return plain;
  return `${plain}\nDetails: ${text.length > max ? `${text.slice(0, max).trimEnd()}…` : text}`;
}

/** What the two above put together, apart again: the plain part, and the raw words if there are any. */
export function splitSaid(text: string): { plain: string; details: string } {
  const m = /\s(?:The server said|Details): /.exec(text);
  return m ? { plain: text.slice(0, m.index), details: text.slice(m.index + m[0].length) } : { plain: text, details: "" };
}

/** Errors from the desktop app arrive as "Error invoking remote method '…': Error: <message>". */
export function bridgeText(e: unknown) {
  return String((e as Error)?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");
}

/** How a fetch failed, from the runtime's own error: it gave up waiting, or nothing answered. */
export function fetchFailure(e: unknown): "timeout" | "down" {
  const name = (e as Error)?.name;
  return name === "TimeoutError" || /timed? ?out/i.test(String((e as Error)?.message ?? "")) ? "timeout" : "down";
}

/**
 * The model server can't be reached. `how`: nothing answered, it took too long, or the request went
 * from the browser, where a server that is running but doesn't allow this site looks the same as
 * one that is off.
 */
export function cantReach(baseUrl: string, how: "down" | "timeout" | "browser" = "down", provider = "") {
  const at = `Chat couldn't reach the model server at ${baseUrl}`;
  if (how === "timeout") return `${at}: it took too long to answer. Check that it's running, then try again.`;
  if (how === "down") return `${at}: it isn't answering. Check that it's running, or fix the address in Settings › Model.`;
  const allow =
    provider === "ollama"
      ? "start Ollama with OLLAMA_ORIGINS set to this site"
      : provider === "lmstudio"
        ? "turn on CORS in LM Studio's server settings"
        : "it also has to allow this site (Ollama: OLLAMA_ORIGINS; LM Studio: turn on CORS)";
  return `${at} from this browser. Check that it's running and the address in Settings › Model is right. If it's on this computer, ${allow}.`;
}

const TOO_LONG = /context|token|too long|too large|maximum|exceed/i;
const NO_SUCH_MODEL = /model_not_found|model\b.*\b(not found|does not exist|doesn't exist|not loaded|unknown|invalid)|(no such|unknown|invalid) model|no models? loaded/i;

/**
 * A failed answer from a model server in plain words: the status says which kind, the server's own
 * message follows. `who` names the server at the start of a sentence ("Anthropic").
 */
export function serverError(status: number, said = "", who = "The model server") {
  const key = who === "Anthropic" ? "your Anthropic API key" : "the API key";
  let plain: string;
  if (status === 401) plain = `${who} didn't accept ${key}. Check it, or add one, in Settings › Model.`;
  else if (status === 403) plain = `${who} refused this request: ${key} may be wrong, or not allowed to do this. Check it in Settings › Model.`;
  else if (status === 429) plain = `${who} is limiting how often you can send. Wait a moment, then try again.`;
  else if ((status === 400 || status === 413) && TOO_LONG.test(said) && !NO_SUCH_MODEL.test(said))
    plain = "This conversation is too long for the model. Start a new chat, or choose a larger Context length in Settings › Model.";
  else if (NO_SUCH_MODEL.test(said) && status < 500)
    plain = `${who} doesn't have that model. Choose another from the model menu in the message box.`;
  else if (status === 404)
    plain = `${who} couldn't find what Chat asked for. Check the model in the model menu, and the address in Settings › Model.`;
  else if (status >= 500) plain = `${who} had a problem of its own. Try again in a moment.`;
  else plain = `${who} refused the request.`;
  return withSaid(plain, said);
}

/** A file that couldn't be written: an export, or one chat saved. */
export const CANT_SAVE_FILE = "Chat couldn't save that file. Check that the disk has room and that you can save in that folder, then try again.";
export const CANT_COPY = "Chat couldn't copy that. Click in the window, then try again.";

/** A project's folder that won't open in Finder. */
export const CANT_OPEN_FOLDER = "Chat couldn't open the folder. It may have been moved or deleted: choose it again in Edit project.";
/** A file of the project that won't open in its app. */
export function cantOpenFile(path: string) {
  return `Chat couldn't open ${path}. It may have been moved or deleted.`;
}

// ── The first screen, where a model is chosen (src/components/chat/first-model.tsx) ─────────────

export const KEY_IN_KEYCHAIN = "Saved encrypted, with a key in your Mac's Keychain.";
export const KEY_IN_BROWSER = "Saved in this browser.";

/** No local server answered. In a browser a running server that doesn't allow this site looks
 *  the same as none, so say both. `origin`: this site's, when requests go from the browser. */
export function noLocalServer(origin?: string) {
  return origin
    ? `Chat can't reach a model server on this computer. Start Ollama or LM Studio and let it allow this site (OLLAMA_ORIGINS=${origin}, or CORS in LM Studio), then look again.`
    : "No model server is running on this computer. Install Ollama (ollama.com) or LM Studio (lmstudio.ai), or start the one you have, then look again.";
}

/** A local server that answered with nothing to chat with. */
export function noModelsOn(provider: string, name: string) {
  const get =
    provider === "ollama"
      ? "Download one in Terminal (for example, ollama pull llama3.2)"
      : provider === "llamacpp"
        ? "Start llama-server with a model (-m)"
        : `Download one in ${name}`;
  return `${name} is running but has no models to chat with. ${get}, then look again.`;
}

/**
 * Why a key or address didn't check out, for the form it was typed into: the sentences above send
 * people to Settings, which they don't need here. Anything else is passed on as it is.
 */
export function checkProblem(
  message: string,
  { name, custom, baseUrl, hasKey, browser }: { name: string; custom: boolean; baseUrl: string; hasKey: boolean; browser: boolean },
) {
  const who = custom ? "The server" : name;
  const said = /The server said: [\s\S]*$/.exec(message)?.[0];
  const then = (plain: string) => (said ? `${plain} ${said}` : plain);
  const starts = (status: number) => ["The model server", "Anthropic"].some((w) => message.startsWith(serverError(status, "", w)));
  if (starts(401) || starts(403))
    return then(hasKey ? `${who} didn't accept that key. Check it and try again.` : `${who} asks for an API key. Add it, then try again.`);
  if (starts(404) && custom) return then("Nothing there lists models. The address usually ends in /v1.");
  if (message.startsWith("Chat couldn't reach the model server at")) {
    if (!custom) return `Chat couldn't reach ${name}. Check your internet connection, then try again.`;
    const allow = browser ? " and allows this site (CORS)" : "";
    return `Chat couldn't reach a server at ${baseUrl}. Check the address, and that the server is running${allow}.`;
  }
  return message;
}
