// One take of Dictate anywhere, from the helper's key events to the pasted words. No Electron here:
// `helper` answers requests (lib/dictate-helper.mjs) and `hud` is the floating pill's window
// (lib/dictate-anywhere.mjs), so tests drive it with fakes (desktop/test/dictate.test.mjs).
//
//   down   → show the pill, the page starts recording; "ask" also reads the selection now, while
//            the app it's in is still in front
//   mode   → Shift joined: "ask" (and the selection is read)
//   cancel → the page throws the take away, the pill hides
//   up     → the page transcribes (and, for "ask", writes), then calls done(take, result)
//   done   → the helper pastes into the app that was in front at `down`, or, if another app is in
//            front by then, leaves the words on the clipboard and the pill says so
//
// A press while a take is still being transcribed or written stops that take, and that press is
// spent: let go and press again to dictate.

/** How long a notice stays on the pill. */
export const NOTICE_MS = 2600;
/** A take whose page never answers is given up after this long. */
export const WORK_LIMIT_MS = 3 * 60 * 1000;
/** The longest wait for the selected text (a busy app can be slow to say). */
export const SELECTION_MS = 1200;

export function createDictateFlow({ helper, hud, timers = { setTimeout, clearTimeout } }) {
  /** "idle" | "recording" | "working" */
  let phase = "idle";
  let take = 0;
  let current = null; // { take, mode, app, selection: Promise<string|null> | null }
  let ignoreHold = false;
  let hideTimer = null;
  let workTimer = null;

  const clear = (t) => t && timers.clearTimeout(t);

  function hideLater(ms = NOTICE_MS) {
    clear(hideTimer);
    hideTimer = timers.setTimeout(() => {
      hideTimer = null;
      if (phase === "idle") hud.hide();
    }, ms);
  }

  function toIdle() {
    phase = "idle";
    clear(workTimer);
    workTimer = null;
  }

  function readSelection(app) {
    if (!app?.pid) return Promise.resolve(null);
    return helper
      .request("selection", { pid: app.pid }, SELECTION_MS)
      .then((answer) => (typeof answer.text === "string" ? answer.text : null))
      .catch(() => null);
  }

  async function up() {
    phase = "working";
    const t = current;
    const selection = t.mode === "ask" ? await (t.selection ?? readSelection(t.app)) : null;
    if (phase !== "working" || current !== t) return;
    hud.send({ type: "stop", take: t.take, mode: t.mode, selection, app: t.app?.name ?? null });
    workTimer = timers.setTimeout(() => {
      if (current !== t || phase !== "working") return;
      hud.send({ type: "cancel", take: t.take });
      toIdle();
      hud.hide();
    }, WORK_LIMIT_MS);
  }

  function onEvent(ev) {
    switch (ev?.event) {
      case "down": {
        if (phase === "working") {
          // Stop the take still being written; this press is spent.
          hud.send({ type: "cancel", take: current.take });
          toIdle();
          hud.hide();
          ignoreHold = true;
          return;
        }
        if (phase !== "idle") return;
        ignoreHold = false;
        const mode = ev.mode === "ask" ? "ask" : "dictate";
        const app = ev.app && typeof ev.app.pid === "number" ? ev.app : null;
        current = { take: ++take, mode, app, selection: mode === "ask" ? readSelection(app) : null };
        phase = "recording";
        clear(hideTimer);
        hud.show();
        hud.send({ type: "start", take: current.take, mode });
        return;
      }
      case "mode": {
        if (phase !== "recording" || ev.mode !== "ask" || current.mode === "ask") return;
        current.mode = "ask";
        current.selection ??= readSelection(current.app);
        hud.send({ type: "mode", take: current.take, mode: "ask" });
        return;
      }
      case "cancel": {
        if (ignoreHold) return void (ignoreHold = false);
        if (phase !== "recording") return;
        hud.send({ type: "cancel", take: current.take });
        toIdle();
        hud.hide();
        return;
      }
      case "up": {
        if (ignoreHold) return void (ignoreHold = false);
        if (phase !== "recording") return;
        void up();
        return;
      }
    }
  }

  /** The page's answer for take `n`: `{ text }` to type, `{ error }` (the pill already shows it),
   *  or `{}` for nothing to do. */
  async function done(n, result) {
    if (phase !== "working" || current?.take !== n) return;
    const t = current;
    toIdle();
    const text = typeof result?.text === "string" ? result.text : "";
    if (!text.trim()) {
      if (result?.error) hideLater();
      else hud.hide();
      return;
    }
    let answer;
    try {
      answer = await helper.request("paste", { text, pid: t.app?.pid ?? null }, 3000);
    } catch {
      answer = { pasted: false, reason: "helper" };
    }
    if (current !== t || phase !== "idle") return; // a new take started meanwhile
    if (answer.pasted) return hud.hide();
    const name = t.app?.name || "The app you were in";
    hud.send({
      type: "notice",
      take: t.take,
      text:
        answer.reason === "app-changed"
          ? `${name} isn't in front anymore, so the words are on the clipboard.`
          : answer.reason === "untrusted"
            ? "Chat can't type without Accessibility. The words are on the clipboard."
            : "Chat couldn't type that.",
    });
    hideLater();
  }

  /** Throws away whatever is under way (turned off, or the helper stopped). */
  function reset() {
    if (current && phase !== "idle") hud.send({ type: "cancel", take: current.take });
    toIdle();
    ignoreHold = false;
    clear(hideTimer);
    hud.hide();
  }

  return { onEvent, done, reset, get phase() { return phase; }, get take() { return current?.take ?? 0; } };
}
