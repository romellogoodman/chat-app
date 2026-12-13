// Renders the app's icons (macOS only):
//   build/icon.svg     → build/icon.icns, the packaged app's icon (electron-builder
//                        picks it up from build/)
//   build/icon-dev.svg → build/icon-dev.png, 512px, the Dock icon for `npm start` (
//                        main.mjs sets it when unpackaged, so a dev run is told apart)
// It rasterizes with Electron itself (an offscreen, transparent window: no Playwright), then
// resizes with `sips` and packs the .icns with `iconutil`. The outputs are committed, so a
// build doesn't need this; re-run it only when icon.svg changes.
//
//   npm run icons
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "..");
const build = path.join(root, "build");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "chat-app-icons-"));

// A throwaway Electron main script: one offscreen, transparent 1024×1024 page showing the SVG,
// captured once it has painted.
const mainScript = path.join(work, "main.cjs");
fs.writeFileSync(
  mainScript,
  `const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
app.dock?.hide();
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1024, height: 1024, useContentSize: true, show: false, frame: false, transparent: true,
    backgroundColor: "#00000000", webPreferences: { offscreen: true } });
  await win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(process.env.ICON_HTML));
  await new Promise((r) => setTimeout(r, 500));
  const image = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });
  fs.writeFileSync(process.env.ICON_OUT, image.resize({ width: 1024, height: 1024 }).toPNG());
  app.quit();
});`,
);

/** One SVG → a 1024px PNG in the work dir. */
function rasterize(name) {
  const svg = fs.readFileSync(path.join(build, `${name}.svg`), "utf8");
  const html = `<!doctype html><html><body style="margin:0;background:transparent">${svg.replace(
    "<svg ",
    '<svg style="display:block;width:1024px;height:1024px" ',
  )}</body></html>`;
  const out = path.join(work, `${name}-1024.png`);
  execFileSync(require("electron"), ["--force-device-scale-factor=1", mainScript], {
    env: { ...process.env, ICON_HTML: html, ICON_OUT: out },
    stdio: "inherit",
  });
  if (!fs.existsSync(out)) throw new Error(`Electron did not render ${name}.svg`);
  return out;
}

function resize(source, size, target) {
  execFileSync("sips", ["-z", String(size), String(size), source, "--out", target], { stdio: "ignore" });
  return target;
}

const master = rasterize("icon");
resize(rasterize("icon-dev"), 512, path.join(build, "icon-dev.png"));

const iconset = path.join(work, "icon.iconset");
fs.mkdirSync(iconset);
for (const size of [16, 32, 128, 256, 512]) {
  resize(master, size, path.join(iconset, `icon_${size}x${size}.png`));
  if (size === 512) fs.copyFileSync(master, path.join(iconset, "icon_512x512@2x.png"));
  else resize(master, size * 2, path.join(iconset, `icon_${size}x${size}@2x.png`));
}
execFileSync("iconutil", ["-c", "icns", iconset, "-o", path.join(build, "icon.icns")]);

fs.rmSync(work, { recursive: true, force: true });
console.log("wrote build/icon.icns and build/icon-dev.png");
