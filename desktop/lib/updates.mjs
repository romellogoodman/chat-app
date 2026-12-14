// Updates through electron-updater from a plain "generic" feed (a folder of files on any web server
// holding latest-mac.yml and the zip). Nothing is published from here. The feed URL comes from
// CHAT_APP_UPDATE_URL, else userData/update.json ({ "url": "https://…/" }); with neither, the app
// says so instead of checking.
import { app } from "electron";
import { createRequire } from "node:module";
import { readJson, userFile } from "./store.mjs";

const require = createRequire(import.meta.url);

export function updateFeedUrl() {
  const url = process.env.CHAT_APP_UPDATE_URL || readJson("update.json", {}).url;
  if (typeof url !== "string" || !/^https?:\/\//.test(url)) return null;
  return url;
}

let updater = null;
function getUpdater(url) {
  if (!updater) {
    ({ autoUpdater: updater } = require("electron-updater"));
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = false;
    updater.logger = null;
    // `npm start` runs unpackaged; let the check run there too, against the same feed.
    if (!app.isPackaged) updater.forceDevUpdateConfig = true;
  }
  updater.setFeedURL({ provider: "generic", url });
  return updater;
}

/** @returns {Promise<{ state: "none-configured" | "up-to-date" | "available" | "error", version?: string, message?: string }>} */
export async function checkForUpdates() {
  const url = updateFeedUrl();
  if (!url) {
    return {
      state: "none-configured",
      message: `No update feed is set up. Set CHAT_APP_UPDATE_URL, or put {"url": "https://…/"} in ${userFile("update.json")}.`,
    };
  }
  try {
    const result = await getUpdater(url).checkForUpdates();
    const version = result?.updateInfo?.version;
    if (!version) return { state: "error", message: "The update feed didn't say which version it has." };
    return result.isUpdateAvailable ? { state: "available", version } : { state: "up-to-date", version: app.getVersion() };
  } catch (error) {
    return { state: "error", message: String(error?.message ?? error).split("\n")[0] };
  }
}

/** Downloads the update found by the last check, then quits and installs it. Needs a signed build. */
export async function downloadAndInstall() {
  const url = updateFeedUrl();
  if (!url) throw new Error("No update feed is set up for this copy of Chat.");
  const u = getUpdater(url);
  await u.downloadUpdate();
  u.quitAndInstall();
}
