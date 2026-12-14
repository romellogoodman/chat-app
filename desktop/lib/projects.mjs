// Project folders. The page can only name a project; which folder that means is kept here, in
// userData/projects.json, which only the main process writes and only after the person picked the
// folder in macOS's open dialog (Claude.app signs its folder list for the same reason: the page
// mustn't be able to point the app at a folder of its choosing). Reads stay inside the folder,
// symlinks included.
import fs from "node:fs/promises";
import path from "node:path";
import { readJson, writeJson } from "./store.mjs";

const FILE = "projects.json";
export const PROJECT_ID = /^[A-Za-z0-9_-]{1,128}$/;

/** Folders never worth listing: version control, dependencies, build output. */
const SKIP = new Set([".git", "node_modules", ".next", "dist", "build", "out", ".venv", "venv", "__pycache__", ".cache", "target", ".turbo", ".DS_Store"]);
const MAX_FILES = 2000;
const MAX_DEPTH = 8;
const READ_MAX_BYTES = 2 * 1024 * 1024;

function folders() {
  const all = readJson(FILE, {});
  return all.folders && typeof all.folders === "object" ? all.folders : {};
}

/** The folder picked for this project, or null. */
export function folderFor(projectId) {
  if (typeof projectId !== "string" || !PROJECT_ID.test(projectId)) return null;
  const p = folders()[projectId];
  return typeof p === "string" ? p : null;
}

export function setFolder(projectId, folder) {
  writeJson(FILE, { folders: { ...folders(), [projectId]: folder } });
}

export function forgetFolder(projectId) {
  const all = folders();
  delete all[projectId];
  writeJson(FILE, { folders: all });
}

/** Files under root (relative paths with "/"), skipping hidden and build folders; at most MAX_FILES. */
export async function listFolder(root) {
  const files = [];
  let truncated = false;
  async function walk(dir, rel, depth) {
    if (files.length >= MAX_FILES) return void (truncated = true);
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (files.length >= MAX_FILES) return void (truncated = true);
      if (SKIP.has(e.name) || (e.name.startsWith(".") && e.name !== ".github")) continue;
      const relPath = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH) await walk(path.join(dir, e.name), relPath, depth + 1);
      } else if (e.isFile()) {
        try {
          const { size } = await fs.stat(path.join(dir, e.name));
          files.push({ path: relPath, size });
        } catch {
          // gone since the listing
        }
      }
    }
  }
  await walk(root, "", 0);
  return { files, truncated };
}

/** Whether `target` (already resolved through symlinks) is inside `root` (also resolved). */
export function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** A file's text, if `rel` stays inside root after resolving symlinks; throws a readable reason. */
export async function readInside(root, rel) {
  if (typeof rel !== "string" || !rel || rel.length > 4096 || path.isAbsolute(rel) || rel.includes("\0")) {
    throw new Error("Not a path inside the project folder.");
  }
  const realRoot = await fs.realpath(root);
  let real;
  try {
    real = await fs.realpath(path.resolve(realRoot, rel));
  } catch {
    throw new Error(`${rel} isn't there any more.`);
  }
  if (!isInside(realRoot, real)) throw new Error("That file is outside the project folder.");
  const info = await fs.stat(real);
  if (!info.isFile()) throw new Error(`${rel} isn't a file.`);
  if (info.size > READ_MAX_BYTES) throw new Error(`${rel} is over 2 MB.`);
  const bytes = await fs.readFile(real);
  if (bytes.includes(0)) throw new Error(`${rel} isn't a text file.`);
  return bytes.toString("utf8");
}
