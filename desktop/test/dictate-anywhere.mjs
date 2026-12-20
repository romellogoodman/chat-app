// Dictate anywhere without a person: the take's flow with a fake helper and pill, and the real
// helper binary (if built: npm run helper) through its JSON-lines protocol. Nothing here presses a
// key, records or pastes; those need a person (agent_docs/desktop.md).
//   cd desktop && npm test
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createDictateFlow, NOTICE_MS, WORK_LIMIT_MS } from "../lib/dictate-flow.mjs";
import { helperExecutable, startHelper } from "../lib/dictate-helper.mjs";

const tick = () => new Promise((r) => setImmediate(r));

function rig({ selection = "the selected words", paste = { pasted: true } } = {}) {
  const log = [];
  const requests = [];
  const timers = [];
  const helper = {
    request(cmd, params) {
      requests.push({ cmd, ...params });
      if (cmd === "selection") return Promise.resolve({ ok: true, text: selection });
      if (cmd === "paste") return typeof paste === "function" ? paste() : Promise.resolve({ ok: true, ...paste });
      return Promise.reject(new Error("unexpected"));
    },
  };
  const hud = {
    show: () => log.push("show"),
    hide: () => log.push("hide"),
    send: (c) => log.push(c),
  };
  const fakeTimers = {
    setTimeout: (fn, ms) => {
      const t = { fn, ms, cleared: false };
      timers.push(t);
      return t;
    },
    clearTimeout: (t) => t && (t.cleared = true),
  };
  const run = (ms) => timers.filter((t) => !t.cleared && t.ms === ms).forEach((t) => ((t.cleared = true), t.fn()));
  const flow = createDictateFlow({ helper, hud, timers: fakeTimers });
  return { flow, log, requests, run };
}

const notes = { pid: 42, name: "Notes", bundleId: "com.apple.Notes" };

test("dictate: hold, let go, the words are pasted into the app that was in front", async () => {
  const { flow, log, requests } = rig();
  flow.onEvent({ event: "down", mode: "dictate", app: notes });
  assert.deepEqual(log, ["show", { type: "start", take: 1, mode: "dictate" }]);
  flow.onEvent({ event: "up", mode: "dictate", ms: 900 });
  await tick();
  assert.deepEqual(log.at(-1), { type: "stop", take: 1, mode: "dictate", selection: null, app: "Notes" });
  assert.equal(requests.length, 0, "no selection read for plain dictation");
  await flow.done(1, { text: "hello there" });
  assert.deepEqual(requests, [{ cmd: "paste", text: "hello there", pid: 42 }]);
  assert.equal(log.at(-1), "hide");
  assert.equal(flow.phase, "idle");
});

test("ask: the selection is read at key-down and goes with the stop", async () => {
  const { flow, log, requests } = rig();
  flow.onEvent({ event: "down", mode: "ask", app: notes });
  assert.deepEqual(requests, [{ cmd: "selection", pid: 42 }]);
  flow.onEvent({ event: "up", mode: "ask", ms: 1500 });
  await tick();
  assert.deepEqual(log.at(-1), { type: "stop", take: 1, mode: "ask", selection: "the selected words", app: "Notes" });
});

test("Shift joining the hold turns it into ask", async () => {
  const { flow, log, requests } = rig({ selection: null });
  flow.onEvent({ event: "down", mode: "dictate", app: notes });
  flow.onEvent({ event: "mode", mode: "ask" });
  flow.onEvent({ event: "mode", mode: "ask" });
  assert.equal(requests.filter((r) => r.cmd === "selection").length, 1);
  assert.deepEqual(log.at(-1), { type: "mode", take: 1, mode: "ask" });
  flow.onEvent({ event: "up", mode: "ask", ms: 800 });
  await tick();
  assert.deepEqual(log.at(-1), { type: "stop", take: 1, mode: "ask", selection: null, app: "Notes" });
});

test("a cancelled hold throws the take away and hides the pill", () => {
  const { flow, log } = rig();
  flow.onEvent({ event: "down", mode: "dictate", app: notes });
  flow.onEvent({ event: "cancel", reason: "chord" });
  assert.deepEqual(log.slice(-2), [{ type: "cancel", take: 1 }, "hide"]);
  assert.equal(flow.phase, "idle");
  flow.onEvent({ event: "up", mode: "dictate", ms: 500 });
  assert.equal(log.length, 4, "a stray up after a cancel does nothing");
});

test("another app in front: not pasted, the pill says the words are on the clipboard", async () => {
  const { flow, log, run } = rig({ paste: { pasted: false, reason: "app-changed", copied: true } });
  flow.onEvent({ event: "down", mode: "dictate", app: notes });
  flow.onEvent({ event: "up", mode: "dictate", ms: 700 });
  await tick();
  await flow.done(1, { text: "hello" });
  assert.equal(log.at(-1).type, "notice");
  assert.match(log.at(-1).text, /Notes isn't in front anymore/);
  run(NOTICE_MS);
  assert.equal(log.at(-1), "hide");
});

test("a press while the last take is still being written stops it, and that press is spent", async () => {
  const { flow, log } = rig();
  flow.onEvent({ event: "down", mode: "ask", app: notes });
  flow.onEvent({ event: "up", mode: "ask", ms: 700 });
  await tick();
  flow.onEvent({ event: "down", mode: "dictate", app: notes });
  assert.deepEqual(log.slice(-2), [{ type: "cancel", take: 1 }, "hide"]);
  const before = log.length;
  flow.onEvent({ event: "up", mode: "dictate", ms: 400 });
  await flow.done(1, { text: "late" });
  assert.equal(log.length, before, "neither the spent press nor the late answer does anything");
  flow.onEvent({ event: "down", mode: "dictate", app: notes });
  assert.deepEqual(log.at(-1), { type: "start", take: 2, mode: "dictate" });
});

test("errors and empty takes: nothing pasted; an error stays on the pill a moment", async () => {
  const { flow, log, requests, run } = rig();
  flow.onEvent({ event: "down", mode: "dictate", app: notes });
  flow.onEvent({ event: "up", mode: "dictate", ms: 700 });
  await tick();
  await flow.done(1, { error: "Nothing was heard." });
  assert.equal(requests.length, 0);
  assert.notEqual(log.at(-1), "hide");
  run(NOTICE_MS);
  assert.equal(log.at(-1), "hide");
  flow.onEvent({ event: "down", mode: "dictate", app: notes });
  flow.onEvent({ event: "up", mode: "dictate", ms: 700 });
  await tick();
  await flow.done(2, {});
  assert.equal(log.at(-1), "hide");
});

test("a page that never answers is given up on", async () => {
  const { flow, log, run } = rig();
  flow.onEvent({ event: "down", mode: "dictate", app: notes });
  flow.onEvent({ event: "up", mode: "dictate", ms: 700 });
  await tick();
  run(WORK_LIMIT_MS);
  assert.deepEqual(log.slice(-2), [{ type: "cancel", take: 1 }, "hide"]);
  assert.equal(flow.phase, "idle");
});

// ── The real helper ─────────────────────────────────────────────────────────────────────────────

const exe = helperExecutable(path.join(import.meta.dirname, "..", "helper-build", "Chat Dictation.app"));
const built = process.platform === "darwin" && fs.existsSync(exe);
const skip = built ? false : "helper not built (npm run helper)";

test("helper: the hold's rules pass their self-test", { skip }, () => {
  const r = spawnSync(exe, ["--self-test"], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout);
  assert.match(r.stdout, /all \d+ passed/);
});

test("helper: it disclaims responsibility, so macOS judges it and not whoever started it", { skip }, () => {
  const disclaimed = JSON.parse(spawnSync(exe, ["--probe"], { encoding: "utf8" }).stdout);
  assert.equal(disclaimed.responsible, true);
  const inherited = JSON.parse(spawnSync(exe, ["--probe", "--no-disclaim"], { encoding: "utf8" }).stdout);
  assert.equal(inherited.responsible, false);
});

test("helper: requests and answers over stdin/stdout; it exits when stdin closes", { skip }, async () => {
  const events = [];
  let exited;
  const gone = new Promise((r) => (exited = r));
  const h = startHelper({ exe, onEvent: (e) => events.push(e), onExit: (code) => exited(code) });
  const status = await h.request("status", {}, 5000);
  assert.equal(typeof status.trusted, "boolean");
  assert.equal(events[0]?.event, "ready");
  const front = await h.request("frontmost");
  assert.ok(front.app === null || typeof front.app.pid === "number");
  await assert.rejects(h.request("selection", {}), /pid/);
  await assert.rejects(h.request("nonsense"), /unknown command/);
  await assert.rejects(h.request("paste", { text: "" }), /text/);
  h.stop();
  assert.equal(await gone, 0);
  await assert.rejects(h.request("status"), /isn't running/);
});
