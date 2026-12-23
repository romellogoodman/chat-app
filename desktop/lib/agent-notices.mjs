// What the app does about agents besides showing their events: whether to notify, what to say,
// and whether to keep the Mac awake. No Electron here (agents-main.mjs hands it in), so it can be
// tested.

/**
 * The notification for an event, or null. Never anything from the chat (no title, question or
 * answer), so an incognito chat gives nothing away.
 */
export function noticeFor(event) {
  switch (event.type) {
    case "approval":
      return "An agent is waiting for you to allow or deny a step.";
    case "question":
      return "An agent has a question for you.";
    case "settled":
      if (event.aborted || event.stopped) return null;
      return event.failed ? FAILED : "An agent finished.";
    case "exit":
      // pi ending between runs, or because Chat ended it, is not news.
      return event.busy && !event.stopped ? FAILED : null;
    default:
      return null;
  }
}
const FAILED = "An agent couldn't finish. Open the chat to see why.";

/**
 * Whether the person is looking at the chat: its window is in front and shows it. An incognito
 * chat has no address, and is dropped when the person leaves it, so its window in front on a
 * page without one counts.
 */
export function lookingAt({ focused, url, chatId, incognito }) {
  if (!focused) return false;
  let params;
  try {
    params = new URL(url).searchParams;
  } catch {
    return false;
  }
  const shown = params.get("chat");
  return shown === chatId || (incognito && !shown && !params.has("project") && !params.has("projects"));
}

/**
 * Keeps the Mac from sleeping while `working` is true: one blocker however many chats are at work,
 * gone when none is. "prevent-app-suspension" lets the display sleep. `blocker` is Electron's
 * powerSaveBlocker.
 */
export function keepAwake(blocker) {
  let id = null;
  return {
    set(working) {
      if (working && id === null) id = blocker.start("prevent-app-suspension");
      else if (!working && id !== null) {
        blocker.stop(id);
        id = null;
      }
    },
  };
}
