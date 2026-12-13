// Chat's desktop shell: one window on the checkout's Next.js server (lib/server.mjs).
// The page is the same one the website serves; the preload only tells it it's in the app.
import { app, BrowserWindow, Menu, nativeImage, nativeTheme, shell } from "electron";
import path from "node:path";
import { BASE, ensureServer, stopOwnServer } from "./lib/server.mjs";

const here = import.meta.dirname;
const DEV_ICON = path.join(here, "build", "icon-dev.png");

if (!app.requestSingleInstanceLock()) app.quit();

let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 820,
    minWidth: 480,
    minHeight: 400,
    show: false,
    titleBarStyle: "hidden",
    trafficLightPosition: { x: 16, y: 18 },
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0a0a0a" : "#ffffff",
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => (win = null));

  // Links to anywhere else open in the browser.
  const external = (url) => !url.startsWith(BASE);
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (external(url)) {
      event.preventDefault();
      if (/^https?:/.test(url)) shell.openExternal(url);
    }
  });
  return win;
}

async function bringUp() {
  const w = win ?? createWindow();
  const ready = ensureServer();
  // Show a waiting page if the server takes more than a moment.
  const slow = setTimeout(() => w.loadFile(path.join(here, "lib", "starting.html")), 300);
  try {
    await ready;
    clearTimeout(slow);
    await w.loadURL(BASE + "/");
  } catch (error) {
    clearTimeout(slow);
    await w.loadFile(path.join(here, "lib", "error.html"));
    w.webContents.executeJavaScript(`document.getElementById("m").textContent = ${JSON.stringify(String(error.message))}`);
    w.show();
  }
}

function buildMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: "appMenu" },
      {
        label: "File",
        submenu: [
          {
            label: "New Chat",
            accelerator: "CmdOrCtrl+Shift+O",
            click: () => win?.webContents.sendInputEvent({ type: "keyDown", keyCode: "O", modifiers: ["cmd", "shift"] }),
          },
          { role: "close" },
        ],
      },
      { role: "editMenu" },
      { role: "viewMenu" },
      { role: "windowMenu" },
    ]),
  );
}

app.on("second-instance", () => {
  if (!win) return bringUp();
  if (win.isMinimized()) win.restore();
  win.focus();
});

app.whenReady().then(() => {
  if (!app.isPackaged) app.dock?.setIcon(nativeImage.createFromPath(DEV_ICON));
  buildMenu();
  bringUp();
  app.on("activate", () => {
    if (!win) bringUp();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
app.on("will-quit", stopOwnServer);
