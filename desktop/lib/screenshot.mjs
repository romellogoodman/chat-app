// Screenshots for vision models: macOS `screencapture -i -x` lets the user drag an area or pick a
// window (Space), writes a PNG to a temp file, and the app hands it to the page as a data URL.
// Capturing other apps' windows needs Screen Recording permission for Chat (System Settings).
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const MAX_BYTES = 25 * 1024 * 1024;
let busy = null;

/** Returns a PNG data URL, or null if the user pressed Escape. Throws a sentence for the page when
 *  macOS wouldn't take the picture. One capture at a time. */
export function captureScreen(args = ["-i", "-x"]) {
  busy ??= (async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-shot-"));
    const file = path.join(dir, "shot.png");
    try {
      // Escape exits 1 with no file and says nothing; a capture macOS refused (no Screen Recording
      // permission) leaves no file either, but says why on stderr.
      const said = await new Promise((resolve) =>
        execFile("/usr/sbin/screencapture", [...args, file], { timeout: 5 * 60 * 1000 }, (_error, _stdout, stderr) =>
          resolve(String(stderr ?? "").trim()),
        ),
      );
      const refused = "Chat couldn't take the screenshot. Allow Chat in System Settings › Privacy & Security › Screen Recording, then try again.";
      if (!fs.existsSync(file)) {
        if (said) throw new Error(refused);
        return null;
      }
      const png = fs.readFileSync(file);
      if (png.length === 0) throw new Error(refused);
      if (png.length > MAX_BYTES) throw new Error(`That screenshot is over ${MAX_BYTES / 1024 / 1024} MB. Drag over a smaller area.`);
      return `data:image/png;base64,${png.toString("base64")}`;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  })().finally(() => {
    busy = null;
  });
  return busy;
}
