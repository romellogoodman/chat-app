// Remembers each window's size and place in userData/window-state.json.
// Windows take numbered slots: the first window open is slot 0, a second one open alongside it is
// slot 1, and so on, so two side-by-side windows reopen side by side. A saved place that no longer
// lands on a connected display is moved back onto the primary one.
import { screen } from "electron";
import { readJson, writeJson } from "./store.mjs";

const FILE = "window-state.json";
const DEFAULT = { width: 1200, height: 820 };
const MIN = { width: 480, height: 400 };
const used = new Set();

function visible(bounds) {
  // At least 120×80 px of the title area must be on some display's work area.
  return screen.getAllDisplays().some(({ workArea: a }) => {
    const w = Math.min(bounds.x + bounds.width, a.x + a.width) - Math.max(bounds.x, a.x);
    const h = Math.min(bounds.y + 80, a.y + a.height) - Math.max(bounds.y, a.y);
    return w >= 120 && h >= 40;
  });
}

function clamp(saved, slot) {
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.max(MIN.width, Math.min(Number(saved?.width) || DEFAULT.width, area.width));
  const height = Math.max(MIN.height, Math.min(Number(saved?.height) || DEFAULT.height, area.height));
  const bounds = { x: Number(saved?.x), y: Number(saved?.y), width, height };
  if (Number.isFinite(bounds.x) && Number.isFinite(bounds.y) && visible(bounds)) return bounds;
  // Centre on the primary display, cascading later windows a little.
  const offset = 28 * slot;
  return {
    width,
    height,
    x: Math.round(area.x + (area.width - width) / 2 + offset),
    y: Math.round(area.y + (area.height - height) / 2 + offset),
  };
}

/** Takes the lowest free slot and returns it with the bounds to open at. */
export function claimWindowState() {
  let slot = 0;
  while (used.has(slot)) slot++;
  used.add(slot);
  const saved = readJson(FILE, {})[slot];
  return { slot, bounds: clamp(saved, slot), maximized: saved?.maximized === true, fullScreen: saved?.fullScreen === true };
}

/** Saves a window's place as it moves and resizes, and frees its slot when it closes. */
export function trackWindowState(win, slot) {
  let timer = null;
  const save = () => {
    clearTimeout(timer);
    timer = null;
    if (win.isDestroyed()) return;
    const all = readJson(FILE, {});
    all[slot] = {
      ...win.getNormalBounds(), // the un-maximized place, so un-maximizing later lands somewhere sane
      maximized: win.isMaximized(),
      fullScreen: win.isFullScreen(),
    };
    try {
      writeJson(FILE, all);
    } catch {
      // not worth failing over
    }
  };
  const soon = () => {
    clearTimeout(timer);
    timer = setTimeout(save, 400);
  };
  for (const event of ["resize", "move", "maximize", "unmaximize", "enter-full-screen", "leave-full-screen"]) {
    win.on(event, soon);
  }
  win.on("close", save);
  win.on("closed", () => {
    clearTimeout(timer);
    used.delete(slot);
  });
}
