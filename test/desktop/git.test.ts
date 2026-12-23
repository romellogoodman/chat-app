// Restore points (desktop/lib/git.mjs) on temp repositories: what a run changed, and putting the
// folder back.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Sha = { sha: string; at: number };
type Changes = { files: { path: string; status: string; binary?: boolean }[]; patch: string };
type Plan = { files: { path: string; action: string }[] };
const { checkpoint, changes, undo } = (await import("../../desktop/lib/git.mjs")) as unknown as {
  checkpoint(folder: string, id: string, now?: number): Promise<Sha>;
  changes(folder: string, sha: string, end?: string): Promise<Changes>;
  undo(folder: string, sha: string, options?: { dryRun?: boolean }): Promise<Plan>;
};

// Every case runs git dozens of times, which a busy machine can stretch well past the default.
vi.setConfig({ testTimeout: 60_000 });

let repo: string;
const git = (...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" });
const write = (file: string, text: string | Buffer) => {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), text);
};
const read = (file: string) => fs.readFileSync(path.join(repo, file), "utf8");
const has = (file: string) => fs.existsSync(path.join(repo, file));
const summary = (c: Changes) => c.files.map((f) => `${f.status} ${f.path}`).sort();
const refs = () => git("for-each-ref", "--format=%(refname)", "refs/chat-app/").split("\n").filter(Boolean);
const commit = () => {
  git("add", "-A");
  git("commit", "-qm", "x");
};

beforeEach(() => {
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "chat-app-git-")));
  git("init", "-q");
});
afterEach(() => {
  execFileSync("chmod", ["-R", "u+w", repo]);
  fs.rmSync(repo, { recursive: true, force: true });
});

/** A repository with tracked, untracked and ignored files, then a run that does everything. */
async function run() {
  write(".gitignore", ".env\nbuild/\n");
  write("kept.txt", "one\n");
  write("gone.txt", "delete me\n");
  write("pic.bin", Buffer.from([0, 1, 2, 0, 255]));
  commit();
  write("untracked.txt", "mine\n");
  write(".env", "SECRET=1\n");
  write("build/out.js", "old\n");
  const start = await checkpoint(repo, "c1");
  write("kept.txt", "two\n");
  fs.rmSync(path.join(repo, "gone.txt"));
  write("pic.bin", Buffer.from([0, 9, 9, 0]));
  write("untracked.txt", "changed\n");
  write("new/made café.txt", "new\n");
  const end = await checkpoint(repo, "c1");
  return { start, end };
}

describe("a run's changes", () => {
  it("lists only what happened between its two checkpoints", async () => {
    const { start, end } = await run();
    write("later.txt", "after the run\n");
    write("kept.txt", "three\n");
    const c = await changes(repo, start.sha, end.sha);
    expect(summary(c)).toEqual([
      "added new/made café.txt",
      "deleted gone.txt",
      "modified kept.txt",
      "modified pic.bin",
      "modified untracked.txt",
    ]);
    expect(c.patch).toContain("+two");
    expect(c.patch).not.toContain("+three");
    expect(c.files.find((f) => f.path === "pic.bin")?.binary).toBe(true);
    // Without an end (older runs): everything since the start.
    expect(summary(await changes(repo, start.sha))).toContain("added later.txt");
  });

  it("keeps earlier runs' checkpoints reachable", async () => {
    const { start, end } = await run();
    await checkpoint(repo, "c1");
    git("gc", "-q", "--prune=now");
    expect(summary(await changes(repo, start.sha, end.sha))).toContain("modified kept.txt");
  });
});

describe("undo", () => {
  it("goes back to before the run, later changes included, leaving ignored files and the index", async () => {
    const { start } = await run();
    write("later.txt", "after the run\n");
    write(".env", "SECRET=2\n");
    const index = git("status", "--porcelain");
    const plan = await undo(repo, start.sha, { dryRun: true });
    expect(plan.files.map((f) => f.path)).toContain("later.txt");
    expect(git("status", "--porcelain")).toBe(index);
    await undo(repo, start.sha, { dryRun: false });
    expect(read("kept.txt")).toBe("one\n");
    expect(read("gone.txt")).toBe("delete me\n");
    expect(read("untracked.txt")).toBe("mine\n");
    expect([...fs.readFileSync(path.join(repo, "pic.bin"))]).toEqual([0, 1, 2, 0, 255]);
    expect(has("new/made café.txt")).toBe(false);
    expect(has("later.txt")).toBe(false);
    expect(read(".env")).toBe("SECRET=2\n");
    expect(read("build/out.js")).toBe("old\n");
  });

  it("never deletes a file that was ignored at the start, even once the run stops ignoring it", async () => {
    write(".gitignore", ".env\nbuild/\n");
    write("logs/a.log", "log\n");
    write(".git/info/exclude", "*.log\n");
    commit();
    write(".env", "SECRET=1\n");
    write("build/out.js", "old\n");
    const start = await checkpoint(repo, "c1");
    write(".gitignore", "");
    write("logs/notes.md", "new, beside an ignored file\n");
    const end = await checkpoint(repo, "c1");
    expect(summary(await changes(repo, start.sha, end.sha))).toEqual(["added logs/notes.md", "modified .gitignore"]);
    await undo(repo, start.sha, { dryRun: false });
    expect(read(".env")).toBe("SECRET=1\n");
    expect(read("build/out.js")).toBe("old\n");
    expect(has("logs/notes.md")).toBe(false);
  });

  it("copes with a huge folder the run stops ignoring", async () => {
    write(".gitignore", "node_modules/\n");
    commit();
    const long = "a-package-with-quite-a-long-name-as-they-tend-to-have/".repeat(3);
    fs.mkdirSync(path.join(repo, "node_modules", long), { recursive: true });
    for (let i = 0; i < 7000; i++) fs.writeFileSync(path.join(repo, "node_modules", long, `${i}.js`), "");
    const start = await checkpoint(repo, "c1");
    write(".gitignore", "");
    const end = await checkpoint(repo, "c1");
    const made = await changes(repo, start.sha, end.sha);
    expect(summary(made)).toEqual(["modified .gitignore"]);
    expect(made.patch).not.toContain("node_modules/a-package");
  });

  it("works before the first commit", async () => {
    write("a.txt", "one\n");
    const start = await checkpoint(repo, "c1");
    write("a.txt", "two\n");
    write("b.txt", "new\n");
    const end = await checkpoint(repo, "c1");
    expect(summary(await changes(repo, start.sha, end.sha))).toEqual(["added b.txt", "modified a.txt"]);
    await undo(repo, start.sha, { dryRun: false });
    expect(read("a.txt")).toBe("one\n");
    expect(has("b.txt")).toBe(false);
  });

  it("stays inside a project folder that's a subfolder of the repository", async () => {
    write("outside.txt", "one\n");
    write("app/inside.txt", "one\n");
    write("app/gone.txt", "x\n");
    write(".gitignore", "*.secret\n");
    commit();
    write("app/key.secret", "k\n");
    const folder = path.join(repo, "app");
    const start = await checkpoint(folder, "c1");
    write("app/inside.txt", "two\n");
    write("app/new.txt", "n\n");
    fs.rmSync(path.join(repo, "app/gone.txt"));
    write("outside.txt", "two\n");
    write(".gitignore", "");
    const end = await checkpoint(folder, "c1");
    expect(summary(await changes(folder, start.sha, end.sha))).toEqual(["added new.txt", "deleted gone.txt", "modified inside.txt"]);
    await undo(folder, start.sha, { dryRun: false });
    expect(read("app/inside.txt")).toBe("one\n");
    expect(read("app/gone.txt")).toBe("x\n");
    expect(has("app/new.txt")).toBe(false);
    expect(read("app/key.secret")).toBe("k\n");
    expect(read("outside.txt")).toBe("two\n");
  });

  // Root ignores the folder's permissions, so there'd be nothing to fail.
  it.skipIf(process.getuid?.() === 0)("puts the files back when it fails partway", async () => {
    write("a.txt", "one\n");
    write("locked/b.txt", "one\n");
    commit();
    const start = await checkpoint(repo, "c1");
    write("a.txt", "two\n");
    write("added.txt", "new\n");
    write("locked/b.txt", "two\n");
    fs.chmodSync(path.join(repo, "locked"), 0o500);
    await expect(undo(repo, start.sha, { dryRun: false })).rejects.toThrow(/left as they were/);
    expect(read("a.txt")).toBe("two\n");
    expect(read("added.txt")).toBe("new\n");
    expect(read("locked/b.txt")).toBe("two\n");
  });
});

describe("pruning", () => {
  const day = 86_400_000;

  it("keeps the last 50 runs of a chat (two checkpoints each)", async () => {
    write("a.txt", "x\n");
    const { sha } = await checkpoint(repo, "c1", 1000);
    const older = Array.from({ length: 100 }, (_, i) => `create refs/chat-app/runs/c1/${Date.now() - 1000 + i}-${i} ${sha}`);
    execFileSync("git", ["update-ref", "--stdin"], { cwd: repo, input: older.join("\n") + "\n" });
    await checkpoint(repo, "c1");
    const kept = refs();
    expect(kept).toHaveLength(100);
    expect(kept.some((r) => /runs\/c1\/0*1000-/.test(r))).toBe(false);
  });

  it("drops the checkpoints of chats untouched for 90 days, old-style ones included", async () => {
    write("a.txt", "x\n");
    const old = Date.now() - 100 * day;
    await checkpoint(repo, "stale", old);
    const legacy = (await checkpoint(repo, "tmp", old)).sha;
    git("update-ref", "refs/chat-app/checkpoints/legacy", legacy);
    await checkpoint(repo, "active", old);
    await checkpoint(repo, "active", Date.now());
    await checkpoint(repo, "c1");
    expect(refs().map((r) => r.split("/")[3]).sort()).toEqual(["active", "active", "c1"]);
  });
});
