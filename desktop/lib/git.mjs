// Checkpoints for agent chats, without touching the person's branch, index or stash.
// A checkpoint is a commit of the folder as it is (tracked and untracked files, minus what
// .gitignore leaves out), built with a temporary index and kept alive by its own ref under
// refs/chat-app/. A run has one from before it and one from after, so its review shows that run
// alone; undo puts the folder's files back as they were before it (deleting files made since),
// again through a temporary index, and puts them as they were if it can't finish.
// Everything is limited to the project folder, which may be a subfolder of the repository.
// No Electron here, so a plain Node script can use it.
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const PATCH_MAX_CHARS = 400_000;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
// Which refs are kept. A card far back still offers Undo, but using it would throw away that much
// work since; git keeps the unreferenced objects a couple of weeks more in any case.
/** Checkpoints kept per chat: two a run, so its last 50 runs. */
const KEEP_PER_CHAT = 100;
/** A chat (deleted ones included: nothing says when one goes) whose newest is older loses them all. */
const KEEP_DAYS = 90;
/** Copies taken just before an undo, kept in case one goes wrong. */
const KEEP_UNDOS = 10;
/** The commit message line naming what .gitignore left out when the checkpoint was taken. */
const IGNORED = "ignored: ";

function git(folder, args, { env, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      // Names as they are, not "\303\251": they're matched and written back.
      ["-c", "core.quotePath=false", ...args],
      { cwd: folder, env: { ...process.env, ...env, GIT_OPTIONAL_LOCKS: "0" }, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) reject(new Error(String(stderr || error.message).trim()));
        else resolve(String(stdout));
      },
    );
    if (input !== undefined) child.stdin.end(input);
  });
}

/** Runs `fn(env)` with GIT_INDEX_FILE pointing at a fresh temporary index. */
async function withTempIndex(fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "chat-app-index-"));
  try {
    return await fn({ GIT_INDEX_FILE: path.join(dir, "index") });
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** Branch and state of the folder's repository, or { repo: false }. */
export async function gitInfo(folder) {
  try {
    const top = (await git(folder, ["rev-parse", "--show-toplevel"])).trim();
    const branch = (await git(folder, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => "")).trim() || null;
    const status = await git(folder, ["status", "--porcelain", "--", "."]);
    const changed = status.split("\n").filter(Boolean).length;
    const files = (await git(folder, ["ls-files", "-co", "--exclude-standard", "--", "."])).split("\n").filter(Boolean).length;
    const ignored = (await git(folder, ["ls-files", "-oi", "--exclude-standard", "--directory", "--", "."]))
      .split("\n")
      .filter(Boolean).length;
    return { repo: true, top, branch, changed, files, ignored };
  } catch {
    return { repo: false };
  }
}

/** The folder as it is now, as a tree object (HEAD's tree with the folder's files on top). */
async function currentTree(folder) {
  return withTempIndex(async (env) => {
    await git(folder, ["read-tree", "HEAD"], { env }).catch(() => {}); // no commits yet: start empty
    await git(folder, ["add", "-A", "--", "."], { env });
    return (await git(folder, ["write-tree"], { env })).trim();
  });
}

/** The files and folders .gitignore leaves out, relative to the folder; folders end in "/". */
async function ignoredIn(folder) {
  const list = async (args, input) => (await git(folder, args, { input })).split("\0").filter(Boolean);
  const entries = await list(["ls-files", "-oi", "--exclude-standard", "--directory", "-z", "--", "."]);
  const dirs = entries.filter((e) => e.endsWith("/"));
  if (!dirs.length) return entries;
  // A folder is also listed when everything in it happens to be ignored: a file added beside those
  // wouldn't be. Only a folder that's ignored itself stands for its contents. (Exit 1: none is.)
  const whole = new Set(await list(["check-ignore", "--stdin", "-z"], dirs.join("\0")).catch(() => []));
  const inOthers = [];
  for (const dir of dirs.filter((d) => !whole.has(d)))
    inOthers.push(...(await list(["ls-files", "-oi", "--exclude-standard", "-z", "--", dir])));
  return [...entries.filter((e) => !e.endsWith("/") || whole.has(e)), ...inOthers];
}

/** What was ignored when a checkpoint was taken (nothing, for one from an older app): gives the
 *  entry a file comes under, itself or a folder. */
async function ignoredAt(folder, sha) {
  const message = await git(folder, ["cat-file", "commit", sha]);
  const line = message.split("\n").find((l) => l.startsWith(IGNORED));
  const list = line ? JSON.parse(line.slice(IGNORED.length)) : [];
  const names = new Set(list);
  const dirs = list.filter((e) => e.endsWith("/"));
  return (file) => (names.has(file) ? file : dirs.find((d) => file.startsWith(d)));
}

/** Commits the folder as it is and keeps it under refs/chat-app/<space>/. */
async function snapshot(folder, space, about, at) {
  const tree = await currentTree(folder);
  const head = (await git(folder, ["rev-parse", "--verify", "-q", "HEAD"]).catch(() => "")).trim();
  const message = `${about}\n\n${IGNORED}${JSON.stringify(await ignoredIn(folder))}\n`;
  const date = `@${Math.floor(at / 1000)} +0000`;
  const sha = (
    await git(folder, ["commit-tree", tree, ...(head ? ["-p", head] : []), "-F", "-"], {
      input: message,
      env: {
        GIT_AUTHOR_NAME: "Chat",
        GIT_AUTHOR_EMAIL: "chat@localhost",
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_NAME: "Chat",
        GIT_COMMITTER_EMAIL: "chat@localhost",
        GIT_COMMITTER_DATE: date,
      },
    })
  ).trim();
  // The time first, so names sort oldest first.
  await git(folder, ["update-ref", `refs/chat-app/${space}/${String(at).padStart(13, "0")}-${sha.slice(0, 8)}`, sha]);
  return { sha, at };
}

/** Drops the refs past the limits above. */
async function prune(folder, now) {
  const listed = await git(folder, ["for-each-ref", "--sort=refname", "--format=%(refname) %(committerdate:unix)", "refs/chat-app/"]);
  const old = (seconds) => now - seconds * 1000 > KEEP_DAYS * 86_400_000;
  /** Ref names with their times, oldest first, by chat (and the pre-undo copies as one group). */
  const groups = new Map();
  for (const line of listed.split("\n").filter(Boolean)) {
    const [name, seconds] = line.split(" ");
    const [, , space, id] = name.split("/");
    // "checkpoints/<chat>" is the one ref per chat older apps made.
    const key = space === "undo" ? "undo" : `chat ${id}`;
    groups.set(key, [...(groups.get(key) ?? []), { name, seconds: Number(seconds) }]);
  }
  const drop = [];
  for (const [key, refs] of groups) {
    const keep = key === "undo" ? KEEP_UNDOS : KEEP_PER_CHAT;
    if (old(Math.max(...refs.map((r) => r.seconds)))) drop.push(...refs);
    else drop.push(...refs.slice(0, Math.max(0, refs.length - keep)));
  }
  if (drop.length) await git(folder, ["update-ref", "--stdin"], { input: drop.map((r) => `delete ${r.name}\n`).join("") });
}

/** Takes a checkpoint for `id` (a chat id); returns { sha, at }. Throws if not a git repository. */
export async function checkpoint(folder, id, now = Date.now()) {
  if (!SAFE_ID.test(id)) throw new Error("Bad checkpoint id.");
  const taken = await snapshot(folder, `runs/${id}`, `Chat checkpoint for ${id}`, now);
  // Tidying up: the checkpoint is taken whether or not it works.
  await prune(folder, now).catch(() => {});
  return taken;
}

function checkSha(sha) {
  if (typeof sha !== "string" || !/^[0-9a-f]{40,64}$/.test(sha)) throw new Error("Bad checkpoint.");
}

/** What changed in the folder between a checkpoint and `end`, or the folder as it is now:
 *  per-file counts and the whole patch. */
export async function changes(folder, sha, end) {
  checkSha(sha);
  if (end !== undefined) checkSha(end);
  for (const commit of [sha, end].filter(Boolean))
    await git(folder, ["cat-file", "-e", `${commit}^{tree}`]).catch(() => {
      throw new Error("This checkpoint is no longer in the folder's git repository.");
    });
  const range = [`${sha}^{tree}`, end ? `${end}^{tree}` : await currentTree(folder)];
  const diff = (...args) => git(folder, ["diff", "--relative", "--no-renames", ...args]);
  // -z: "S\0path\0…", and "added\tremoved\tpath\0…".
  const nameStatus = (await diff("--name-status", "-z", ...range, "--", ".")).split("\0");
  const status = new Map();
  for (let i = 0; i + 1 < nameStatus.length; i += 2) status.set(nameStatus[i + 1], nameStatus[i]);
  // A file that was ignored at the checkpoint isn't one the run made, though it shows as new once
  // .gitignore changes. Undo must not delete it.
  const wasIgnored = await ignoredAt(folder, sha);
  const hidden = new Map();
  for (const [file, s] of status) {
    const entry = s === "A" ? wasIgnored(file) : undefined;
    if (entry) hidden.set(file, entry);
  }
  const files = (await diff("--numstat", "-z", ...range, "--", "."))
    .split("\0")
    .filter(Boolean)
    .flatMap((l) => {
      const [a, d, ...p] = l.split("\t");
      const file = p.join("\t");
      if (hidden.has(file)) return [];
      const binary = a === "-";
      return {
        path: file,
        added: binary ? 0 : Number(a),
        removed: binary ? 0 : Number(d),
        status: status.get(file) === "A" ? "added" : status.get(file) === "D" ? "deleted" : "modified",
        ...(binary && { binary: true }),
      };
    });
  // By folder where one was ignored whole: node_modules has more files than a command line takes.
  const except = [...new Set(hidden.values())].map((entry) => `:(exclude,literal)${entry}`);
  let patch = files.length ? await diff(...range, "--", ".", ...except) : "";
  const truncated = patch.length > PATCH_MAX_CHARS;
  if (truncated) patch = patch.slice(0, PATCH_MAX_CHARS);
  return { files, patch, truncated };
}

const planOf = (files) => files.map((f) => ({ path: f.path, action: f.status === "added" ? "delete" : "restore" }));

/** Deletes and restores the plan's files, so that they match the commit. */
async function apply(folder, sha, plan) {
  const root = await fs.realpath(folder);
  for (const f of plan.filter((p) => p.action === "delete")) {
    const abs = path.resolve(root, f.path);
    if (path.relative(root, abs).startsWith("..")) continue;
    await fs.rm(abs, { force: true });
  }
  const restore = plan.filter((p) => p.action === "restore").map((p) => p.path);
  if (restore.length) {
    await withTempIndex(async (env) => {
      await git(folder, ["read-tree", sha], { env });
      // checkout-index takes paths relative to the current folder, like the diff above.
      await git(folder, ["checkout-index", "-f", "-z", "--stdin"], { env, input: restore.join("\0") + "\0" });
    });
  }
}

/**
 * Puts the folder's files back as they were at the checkpoint. With dryRun, only says what it
 * would do: { files: [{ path, action: "restore" | "delete" }] }. A copy is taken first; if the
 * files can't all be put back, those already changed are returned to it.
 */
export async function undo(folder, sha, { dryRun = false } = {}) {
  const plan = planOf((await changes(folder, sha)).files);
  if (dryRun || !plan.length) return { files: plan };
  const before = await snapshot(folder, "undo", "Before Chat's undo", Date.now());
  try {
    await apply(folder, sha, plan);
  } catch (error) {
    const planned = new Set(plan.map((p) => p.path));
    try {
      // Only what actually moved: the file that couldn't be written is likely still unwritable.
      const moved = planOf((await changes(folder, before.sha)).files).filter((p) => planned.has(p.path));
      await apply(folder, before.sha, moved);
    } catch {
      throw new Error(`Undo stopped partway. A copy of your files from just before is in git as ${before.sha}.\n${error.message}`);
    }
    throw new Error(`Undo couldn't finish, so your files were left as they were.\n${error.message}`);
  }
  return { files: plan };
}
