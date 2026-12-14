// Small JSON files in userData: window places, preferences, encrypted secrets.
// Each read tolerates a missing or broken file; each write is atomic (temp file, then rename).
import { app } from "electron";
import fs from "node:fs";
import path from "node:path";

export function userFile(name) {
  return path.join(app.getPath("userData"), name);
}

export function readJson(name, fallback) {
  try {
    const value = JSON.parse(fs.readFileSync(userFile(name), "utf8"));
    return value && typeof value === "object" ? value : fallback;
  } catch {
    return fallback;
  }
}

export function writeJson(name, value) {
  const file = userFile(name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// prefs.json: flags the app keeps for itself, e.g. { "confirmQuitWhileBusy": false }.
export const prefs = {
  get(key, fallback) {
    const all = readJson("prefs.json", {});
    return key in all ? all[key] : fallback;
  },
  set(key, value) {
    writeJson("prefs.json", { ...readJson("prefs.json", {}), [key]: value });
  },
};
