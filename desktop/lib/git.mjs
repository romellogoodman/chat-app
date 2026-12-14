// Checkpoints for agent chats, without touching the person's branch, index or stash.
// A checkpoint is a commit of the folder as it is (tracked and untracked files, minus what
// .gitignore leaves out), built with a temporary index and kept alive by a ref under
// refs/chat-app/checkpoints/. Diffs compare it with the folder now; undo puts the folder's files
// back as they were (deleting files made since), again through a temporary index.
// Everything is limited to the project folder, which may be a subfolder of the repository.
// No Electron here, so a plain Node script can use it.
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const PATCH_MAX_CHARS = 400_000;
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

function git(folder, args, { env, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      args,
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

/** Takes a checkpoint for `id` (a chat id); returns { sha, at }. Throws if not a git repository. */
export async function checkpoint(folder, id) {
  if (!SAFE_ID.test(id)) throw new Error("Bad checkpoint id.");
  const tree = await currentTree(folder);
  const head = (await git(folder, ["rev-parse", "--verify", "-q", "HEAD"]).catch(() => "")).trim();
  const at = Date.now();
  const args = ["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", `Chat checkpoint for ${id}`];
  const sha = (
    await git(folder, args, {
      env: {
        GIT_AUTHOR_NAME: "Chat",
        GIT_AUTHOR_EMAIL: "chat@localhost",
        GIT_COMMITTER_NAME: "Chat",
        GIT_COMMITTER_EMAIL: "chat@localhost",
      },
    })
  ).trim();
  await git(folder, ["update-ref", `refs/chat-app/checkpoints/${id}`, sha]);
  return { sha, at };
}

function checkSha(sha) {
  if (typeof sha !== "string" || !/^[0-9a-f]{40,64}$/.test(sha)) throw new Error("Bad checkpoint.");
}

/** What changed in the folder since the checkpoint: per-file counts and the whole patch. */
export async function changes(folder, sha) {
  checkSha(sha);
  const tree = await currentTree(folder);
  const range = [`${sha}^{tree}`, tree];
  const numstat = await git(folder, ["diff", "--relative", "--no-renames", "--numstat", ...range, "--", "."]);
  const nameStatus = await git(folder, ["diff", "--relative", "--no-renames", "--name-status", ...range, "--", "."]);
  const status = new Map(
    nameStatus
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        const [s, ...p] = l.split("\t");
        return [p.join("\t"), s];
      }),
  );
  const files = numstat
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [a, d, ...p] = l.split("\t");
      const file = p.join("\t");
      const binary = a === "-";
      return {
        path: file,
        added: binary ? 0 : Number(a),
        removed: binary ? 0 : Number(d),
        status: status.get(file) === "A" ? "added" : status.get(file) === "D" ? "deleted" : "modified",
        ...(binary && { binary: true }),
      };
    });
  let patch = files.length ? await git(folder, ["diff", "--relative", "--no-renames", ...range, "--", "."]) : "";
  const truncated = patch.length > PATCH_MAX_CHARS;
  if (truncated) patch = patch.slice(0, PATCH_MAX_CHARS);
  return { files, patch, truncated };
}

/**
 * Puts the folder's files back as they were at the checkpoint. With dryRun, only says what it
 * would do: { files: [{ path, action: "restore" | "delete" }] }.
 */
export async function undo(folder, sha, { dryRun = false } = {}) {
  const { files } = await changes(folder, sha);
  const plan = files.map((f) => ({ path: f.path, action: f.status === "added" ? "delete" : "restore" }));
  if (dryRun || !plan.length) return { files: plan };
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
      await git(folder, ["checkout-index", "-f", "--stdin"], { env, input: restore.join("\n") + "\n" });
    });
  }
  return { files: plan };
}
