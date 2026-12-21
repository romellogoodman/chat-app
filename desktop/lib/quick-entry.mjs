// Quick entry: a global shortcut (⌥Space, or ⌃⌥Space when another app holds that) shows a small
// floating message box over whatever is in front. Enter starts a new chat in the main window with
// the words and sends them; Esc, or clicking elsewhere, hides it. The box is the page's own
// composer at BASE/quick, in a frameless, transparent panel that doesn't bring Chat's other
// windows forward.
import { BrowserWindow, globalShortcut, screen } from "electron";

/** Tried in order; the first one macOS lets us have is the shortcut. */
const SHORTCUTS = [
  { accelerator: "Alt+Space", label: "⌥Space" },
  { accelerator: "Control+Alt+Space", label: "⌃⌥Space" },
];
const WIDTH = 680;
const MIN_HEIGHT = 120;
const MAX_HEIGHT = 520;

let win = null;
let loaded = null;
let shortcut = null;
let options = null;
let shownAt = 0;

/** `url`: the page to load; `ready()`: resolves once the server answers; `webPreferences`: the
 *  main windows' (same preload, same sandbox). */
export function setUpQuickEntry(opts) {
  options = opts;
  for (const s of SHORTCUTS) {
    try {
      if (globalShortcut.register(s.accelerator, toggleQuickEntry)) {
        shortcut = s;
        break;
      }
    } catch {
      // an accelerator this Electron can't parse: try the next
    }
  }
  if (!shortcut) console.warn("chat-app: neither ⌥Space nor ⌃⌥Space is free; quick entry is off.");
  return shortcut;
}

/** The shortcut in use ("⌥Space"), or null when none could be registered. */
export function quickEntryShortcut() {
  return shortcut?.label ?? null;
}

export function isQuickEntry(w) {
  return w !== null && w === win;
}

function create() {
  win = new BrowserWindow({
    width: WIDTH,
    height: MIN_HEIGHT,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false, // the page draws the card's shadow
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    type: "panel", // macOS: takes keys without activating the app, shows over full-screen apps
    alwaysOnTop: true,
    webPreferences: options.webPreferences,
  });
  win.setAlwaysOnTop(true, "floating");
  // A panel shows over full-screen apps as it is; letting Electron switch the process type
  // (its default) knocks Chat out of the Dock: no running dot once the windows close.
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  // Clicking elsewhere hides it; not in the moment it takes focus (macOS can blur it once then).
  win.on("blur", () => {
    if (Date.now() - shownAt > 400) hideQuickEntry();
  });
  win.on("closed", () => {
    win = null;
    loaded = null;
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  loaded = options
    .ready()
    .then(() => win.loadURL(options.url))
    .catch((error) => {
      loaded = null;
      throw error;
    });
  return win;
}

/** Loads the page ahead of time, so the first ⌥Space shows at once. */
export function prepareQuickEntry() {
  if (!win && options) create();
  return loaded;
}

/** Shows the box, or hides it when it's showing (the shortcut's action). */
export async function toggleQuickEntry() {
  if (win?.isVisible()) return hideQuickEntry();
  if (!win) create();
  try {
    await loaded;
  } catch {
    return; // the server isn't up; the main window shows why
  }
  if (!win || win.isDestroyed()) return;
  // Centred on the screen under the pointer, a quarter of the way down.
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const [, height] = win.getSize();
  win.setBounds({
    x: Math.round(workArea.x + (workArea.width - WIDTH) / 2),
    y: Math.round(workArea.y + workArea.height / 4),
    width: WIDTH,
    height,
  });
  shownAt = Date.now();
  win.show();
  win.focus();
  win.webContents.send("chat:quick-shown");
}

export function hideQuickEntry() {
  if (win?.isVisible()) win.hide();
}

/** The page's height for its content (the card and its shadow's room). The top edge stays put. */
export function resizeQuickEntry(height) {
  if (!win || typeof height !== "number" || !Number.isFinite(height)) return;
  const h = Math.round(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, height)));
  const [x, y] = win.getPosition();
  win.setBounds({ x, y, width: WIDTH, height: h });
}
