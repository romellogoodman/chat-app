// Performance benchmark for the chat page, run against a production build.
//
//   npm run bench                       # build, then every train scenario, 5 reps
//   node bench/run.mjs [label] [--reps=5] [--split=train|test|all] [--only=bundle,load,stream,type,search]
//                      [--scenario=a,b] [--cpu=4] [--dir=<checkout>] [--base=<checkout>] [--port=3999]
//                      [--channel=chrome] [--profile[=N]]
//
// A/B: build both checkouts, then `node bench/run.mjs <label> --base=<the other checkout>`; each
// rep runs both apps back to back and the B/A lines give the paired change.
//
// Starts `next start` (in --dir, default this checkout, which must be built) and a fake
// OpenAI-compatible SSE server, drives Playwright's Chromium (npx playwright-core install
// chromium-headless-shell, if missing) with playwright-core, and writes
// bench/results/<label>.json. Chats are seeded into the page's own IndexedDB (`chat-app-chats`)
// before the app opens. See bench/RESULTS.md for the scenarios and how to read the numbers.
//
// Scenarios are split: "train" ones are measured every round; "test" (held-out) ones have other
// shapes and seeds and are only run at the end, to catch a change fitted to the train cases.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { chromium } from "playwright-core";
import { END, makeChats, makeHistory, makeReply, tokenize } from "./content.mjs";
import { startFakeServer } from "./fake-server.mjs";

const args = Object.fromEntries(
  process.argv.slice(2).filter((a) => a.startsWith("--")).map((a) => a.slice(2).split("=")),
);
const label = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "run";
const REPS = Number(args.reps ?? 5);
const CPU = Number(args.cpu ?? 4);
const ONLY = (args.only ?? "bundle,load,stream,type,switch,search").split(",");
const SPLIT = args.split ?? "train";
const APP_PORT = Number(args.port ?? 3999);
const MODEL_PORT = APP_PORT - 1;
const HERE = path.resolve(import.meta.dirname, "..");
const ROOT = path.resolve(args.dir ?? HERE);
// The app under test. With --base=<checkout>, two apps run side by side (A: the base, B: this
// one) and every rep runs both, alternating which goes first, so drift in machine load hits both
// sides alike; the change is read from the paired B/A ratios.
let APP = `http://127.0.0.1:${APP_PORT}`;

// The long thread the stream/type scenarios open is "bench"; the rest is filler for the sidebar.
const SCENARIOS = [
  // First load: JS fetched, first paint, hydration, and when the saved chats are listed.
  { kind: "load", name: "load-empty", split: "train", chats: 0 },
  { kind: "load", name: "load-seeded", split: "train", chats: 300, seed: 3, history: 60 },
  { kind: "load", name: "load-heldout", split: "test", chats: 1000, seed: 41, history: 200 },
  // A long reply streaming in (~300 tokens/s): main-thread time, long tasks, store saves.
  { kind: "stream", name: "long-reply", split: "train", seed: 11, tokens: 4000, history: 0, chats: 300 },
  { kind: "stream", name: "long-history", split: "train", seed: 23, tokens: 3000, history: 60, chats: 300 },
  { kind: "stream", name: "stream-heldout", split: "test", seed: 97, tokens: 3500, history: 40, chats: 800, tables: true, reasoning: 400 },
  // Typing in the composer of a long chat: per-keystroke latency (Event Timing) and script time.
  { kind: "type", name: "type-long", split: "train", seed: 31, history: 120, chats: 300, text: "Can you explain the second code block again, more slowly?" },
  { kind: "type", name: "type-heldout", split: "test", seed: 61, history: 400, short: true, chats: 1000, text: "ok and what about the table above; does it hold up" },
  // Opening chats from the sidebar, one after another: per-click latency (Event Timing).
  { kind: "switch", name: "switch-chats", split: "train", seed: 9, chats: 300, picks: [1, 4, 2, 9, 3, 12, 6, 0] },
  { kind: "switch", name: "switch-heldout", split: "test", seed: 83, chats: 1000, picks: [2, 7, 1, 15, 4, 30, 0, 5] },
  // Search (⌘K): opening it (indexes every chat) and typing a query.
  { kind: "search", name: "search-many", split: "train", seed: 5, chats: 500, query: "stream buffer" },
  { kind: "search", name: "search-heldout", split: "test", seed: 77, chats: 1500, query: "async latency ma" },
];

const SETTINGS = { baseUrl: `http://127.0.0.1:${MODEL_PORT}/v1`, apiKey: "", model: "bench", systemPrompt: "", connection: "browser" };

/** The chats a scenario starts with: the long "bench" thread first (if any), then filler. */
function chatsFor(sc) {
  const chats = sc.chats ? makeChats(sc.seed ?? 1, sc.chats) : [];
  if (sc.history) {
    const messages = sc.short
      ? makeHistory(sc.seed, sc.history, 25)
      : makeHistory(sc.seed, sc.history);
    chats.unshift({ id: "bench", title: "Bench history", messages, createdAt: Date.now(), updatedAt: Date.now() });
  }
  return chats;
}

// Before the app's first load: settings in localStorage, chats straight into IndexedDB, in the
// rows src/lib/storage/indexeddb.ts writes. Done from a page on the app's origin that isn't the app.
async function seed(context, chats) {
  await context.addInitScript(`(() => {
    if (location.origin !== ${JSON.stringify(APP)}) return;
    if (!localStorage.getItem("chat-app:settings"))
      localStorage.setItem("chat-app:settings", ${JSON.stringify(JSON.stringify(SETTINGS))});
  })()`);
  if (!chats.length) return;
  const page = await context.newPage();
  await page.goto(`${APP}/icon.svg`);
  await page.evaluate(async (chats) => {
    const db = await new Promise((resolve, reject) => {
      const req = indexedDB.open("chat-app-chats", 1);
      req.onupgradeneeded = () => {
        for (const [name, keyPath] of [["chats", "id"], ["projects", "id"], ["pictures", "hash"]])
          if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name, { keyPath });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction("chats", "readwrite");
    for (const c of chats) tx.objectStore("chats").put({ id: c.id, updatedAt: c.updatedAt, changedAt: Date.now(), data: c });
    await new Promise((resolve, reject) => ((tx.oncomplete = resolve), (tx.onerror = reject)));
    db.close();
  }, chats);
  await page.close();
}

// Counters the page keeps for us: React commits (React calls the devtools hook on every commit,
// production builds included), long tasks, Event Timing entries, and time spent in IndexedDB puts
// (structured cloning a chat is the synchronous part of a save).
const PROBE = `(() => {
  window.__commits = 0;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, isDisabled: false, renderers: new Map(),
    inject() { return 1; }, checkDCE() {}, onScheduleFiberRoot() {},
    onCommitFiberRoot() { window.__commits++; }, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
  };
  window.__longtasks = [];
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__longtasks.push([e.startTime, e.duration]); })
    .observe({ type: "longtask", buffered: true });
  window.__events = [];
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (e.interactionId) window.__events.push([e.startTime, e.interactionId, e.duration, e.name]); })
    .observe({ type: "event", durationThreshold: 16, buffered: true });
  window.__lcp = 0;
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lcp = e.startTime; })
    .observe({ type: "largest-contentful-paint", buffered: true });
  window.__put = { ms: 0, n: 0 };
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...a) {
    const t = performance.now();
    try { return put.apply(this, a); } finally { window.__put.ms += performance.now() - t; window.__put.n++; }
  };
  const tick = () => {
    const t = document.querySelector("textarea");
    if (t && Object.keys(t).some((k) => k.startsWith("__reactFiber"))) window.__hydrated = performance.now();
    else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  const listed = () => {
    if (!window.__expectTitle) return;
    const nav = document.querySelector('nav[aria-label="Chats"]');
    if (window.__expectTitle && nav?.textContent.includes(window.__expectTitle)) window.__listed = performance.now();
    else requestAnimationFrame(listed);
  };
  requestAnimationFrame(listed);
})()`;

async function waitForHttp(url, ms = 60000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for ${url}`);
}

async function metrics(cdp) {
  const { metrics } = await cdp.send("Performance.getMetrics");
  return Object.fromEntries(metrics.map((m) => [m.name, m.value]));
}

const delta = (a, b, k) => (b[k] - a[k]) * 1000;

// --profile: a CPU profile around the measured part of each run, summed over runs and printed as
// self time by function (names are minified in a production build: read them with the script).
const profileSelf = new Map();
async function profileStart(cdp) {
  if (!args.profile) return;
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
  await cdp.send("Profiler.start");
}
async function profileStop(cdp) {
  if (!args.profile) return;
  const { profile } = await cdp.send("Profiler.stop");
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  profile.samples.forEach((id, i) => {
    const f = byId.get(id).callFrame;
    const script = f.url ? f.url.split("/").pop() : "";
    const key = `${f.functionName || "(anon)"} ${script}:${f.lineNumber}:${f.columnNumber}`;
    profileSelf.set(key, (profileSelf.get(key) ?? 0) + (profile.timeDeltas[i] ?? 0));
  });
}
function profileReport() {
  if (!args.profile) return;
  const top = [...profileSelf].sort((a, b) => b[1] - a[1]).slice(0, Number(args.profile) || 30);
  console.log("self time by function (ms, all runs)\n" + top.map(([k, v]) => `${(v / 1000).toFixed(0).padStart(7)}  ${k}`).join("\n"));
}

/** Opens the app with `chats` seeded; for a scenario with history, opens the "bench" chat. */
async function openApp(browser, chats, { history, expectTitle } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await seed(context, chats);
  await context.addInitScript(PROBE);
  if (expectTitle) await context.addInitScript(`window.__expectTitle = ${JSON.stringify(expectTitle)}`);
  const page = await context.newPage();
  page.on("crash", () => console.error("page crashed"));
  page.on("pageerror", (e) => console.error("pageerror", e.message));
  page.on("close", () => process.env.BENCH_DEBUG && console.error("page closed", new Date().toISOString()));
  page.on("framenavigated", (f) => process.env.BENCH_DEBUG && console.error("nav", f.url()));
  page.on("popup", (p) => process.env.BENCH_DEBUG && console.error("popup", p.url()));
  page.on("console", (m) => process.env.BENCH_DEBUG && console.error("console", m.type(), m.text().slice(0, 300)));
  browser.on("disconnected", () => process.env.BENCH_DEBUG && console.error("browser disconnected"));
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  if (process.env.BENCH_DEBUG) {
    cdp.on("Inspector.detached", (e) => console.error("detached", JSON.stringify(e)));
    cdp.on("Inspector.targetCrashed", () => console.error("target crashed"));
  }
  await page.goto(APP, { waitUntil: "networkidle" });
  if (history) {
    await page.getByRole("button", { name: "Bench history", exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll("pre").length > 3 || document.querySelectorAll("[data-code], .prose-chat").length > 3);
    await page.waitForTimeout(500);
  }
  return { context, page, cdp };
}

/** Per-interaction latency (the longest event of each interaction), from Event Timing. */
function interactions(events, since) {
  const by = new Map();
  for (const [t, id, d] of events) if (t >= since) by.set(id, Math.max(by.get(id) ?? 0, d));
  return [...by.values()];
}
const pct = (xs, p) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};

async function streamRun(browser, ctl, sc) {
  const reply = makeReply(sc.seed + 1, sc.tokens, { tables: sc.tables }) + "\n\n" + END;
  ctl.next = {
    content: tokenize(reply),
    reasoning: sc.reasoning ? tokenize(makeReply(sc.seed + 2, sc.reasoning).replace(/```/g, "")) : [],
  };
  const { context, page, cdp } = await openApp(browser, chatsFor(sc), { history: sc.history });
  await page.locator("textarea").fill("Write a long answer.");
  await page.waitForTimeout(300);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
  const before = await metrics(cdp);
  const p0 = await page.evaluate(() => ({ c: window.__commits, lt: window.__longtasks.length, put: { ...window.__put } }));
  const t0 = Date.now();
  await profileStart(cdp);
  await page.locator("textarea").press("Enter");
  if (process.env.BENCH_DEBUG) console.error("sent", new Date().toISOString());
  await page.waitForFunction((end) => document.body.textContent.includes(end), END, { polling: 100, timeout: 300000 });
  const t1 = Date.now();
  if (process.env.BENCH_DEBUG) console.error("end seen", new Date().toISOString());
  // Let the last render settle, then read the counters. (Under the 300 ms save debounce: in the
  // held-out scenario Chrome itself has exited right after that last save; see bench/RESULTS.md.)
  await page.waitForTimeout(250);
  const after = await metrics(cdp);
  await profileStop(cdp);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  const p1 = await page.evaluate((lt) => ({ c: window.__commits, lts: window.__longtasks.slice(lt), put: window.__put }), p0.lt);
  await context.close().catch(() => {});
  return {
    wallMs: t1 - t0,
    lagMs: Math.max(0, t1 - ctl.doneAt),
    taskMs: delta(before, after, "TaskDuration"),
    scriptMs: delta(before, after, "ScriptDuration"),
    layoutMs: delta(before, after, "LayoutDuration") + delta(before, after, "RecalcStyleDuration"),
    commits: p1.c - p0.c,
    // The main thread is saturated while a reply streams under 4x throttling, so React adapts by
    // committing less often; script time per commit is the cost of one streamed update.
    scriptPerCommitMs: delta(before, after, "ScriptDuration") / Math.max(1, p1.c - p0.c),
    blockingMs: p1.lts.reduce((s, [, d]) => s + Math.max(0, d - 50), 0),
    maxTaskMs: Math.max(0, ...p1.lts.map(([, d]) => d)),
    saveMs: p1.put.ms - p0.put.ms,
    saves: p1.put.n - p0.put.n,
  };
}

async function typeRun(browser, sc) {
  const { context, page, cdp } = await openApp(browser, chatsFor(sc), { history: sc.history });
  const box = page.locator("textarea");
  await box.click();
  await page.waitForTimeout(300);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
  const since = await page.evaluate(() => performance.now());
  const before = await metrics(cdp);
  await profileStart(cdp);
  // A steady typist (~9 keys/s); each key's latency is the time from the key to the next paint.
  await page.keyboard.type(sc.text, { delay: 110 });
  await page.waitForTimeout(600);
  const after = await metrics(cdp);
  await profileStop(cdp);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  const ev = await page.evaluate(() => window.__events);
  const typed = await box.inputValue();
  await context.close();
  if (typed !== sc.text) throw new Error(`typed text didn't land: ${JSON.stringify(typed)}`);
  const lat = interactions(ev, since);
  const keys = sc.text.length;
  return {
    keyP50Ms: pct(lat, 0.5),
    keyP90Ms: pct(lat, 0.9),
    keyMaxMs: Math.max(0, ...lat),
    // Under 16 ms a key isn't reported at all; count those as 16 for the mean.
    keyMeanMs: (lat.reduce((a, b) => a + b, 0) + (keys - lat.length) * 16) / keys,
    scriptPerKeyMs: delta(before, after, "ScriptDuration") / keys,
    taskPerKeyMs: delta(before, after, "TaskDuration") / keys,
  };
}

async function switchRun(browser, sc) {
  const chats = chatsFor(sc);
  const { context, page, cdp } = await openApp(browser, chats, { expectTitle: chats[0].title });
  await page.waitForFunction(() => window.__listed, null, { timeout: 60000 });
  await page.waitForTimeout(800);
  // Find the rows before measuring: Playwright's role queries run in the page and would count.
  const nav = page.locator('nav[aria-label="Chats"]');
  const rows = [];
  for (const k of sc.picks) rows.push(await nav.getByRole("button", { name: chats[k].title, exact: true }).first().elementHandle());
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
  const since = await page.evaluate(() => performance.now());
  const before = await metrics(cdp);
  await profileStart(cdp);
  for (const [i, k] of sc.picks.entries()) {
    await rows[i].click();
    await page.waitForFunction((t) => document.querySelector("header")?.textContent.includes(t), chats[k].title);
    await page.waitForTimeout(400);
  }
  const after = await metrics(cdp);
  await profileStop(cdp);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  const ev = await page.evaluate(() => window.__events);
  await context.close();
  const lat = interactions(ev, since);
  return {
    clickP50Ms: pct(lat, 0.5),
    clickMaxMs: Math.max(0, ...lat),
    scriptPerClickMs: delta(before, after, "ScriptDuration") / sc.picks.length,
    taskPerClickMs: delta(before, after, "TaskDuration") / sc.picks.length,
  };
}

async function searchRun(browser, sc) {
  const chats = chatsFor(sc);
  const { context, page, cdp } = await openApp(browser, chats, { expectTitle: chats[0].title });
  await page.waitForFunction(() => window.__listed, null, { timeout: 60000 });
  await page.waitForTimeout(500);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
  const since = await page.evaluate(() => performance.now());
  const before = await metrics(cdp);
  const t0 = await page.evaluate(() => performance.now());
  await page.keyboard.press("Control+k");
  const input = page.getByRole("dialog").locator("input");
  await input.waitFor();
  const opened = await page.evaluate(() => performance.now());
  await page.waitForTimeout(300);
  const typeFrom = await page.evaluate(() => performance.now());
  await profileStart(cdp);
  await page.keyboard.type(sc.query, { delay: 150 });
  await page.waitForTimeout(600);
  const after = await metrics(cdp);
  await profileStop(cdp);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  const ev = await page.evaluate(() => window.__events);
  const hits = await page.getByRole("dialog").locator("li").count();
  await context.close();
  if (!hits) throw new Error("search found nothing");
  const openLat = interactions(ev, since).filter((_, i) => i === 0);
  const lat = interactions(ev, typeFrom);
  return {
    openMs: Math.max(opened - t0, openLat[0] ?? 0),
    // The key's own latency (to the next paint), apart from Playwright noticing the box.
    openPaintMs: openLat[0] ?? 0,
    keyP50Ms: pct(lat, 0.5),
    keyMaxMs: Math.max(0, ...lat),
    keyMeanMs: (lat.reduce((a, b) => a + b, 0) + (sc.query.length - lat.length) * 16) / sc.query.length,
    taskMs: delta(before, after, "TaskDuration"),
    hits,
  };
}

async function loadRun(browser, sc) {
  const chats = chatsFor(sc);
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await seed(context, chats);
  await context.addInitScript(PROBE);
  if (chats.length) await context.addInitScript(`window.__expectTitle = ${JSON.stringify(chats[1]?.title ?? chats[0].title)}`);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false, latency: 40, downloadThroughput: (10 * 1024 * 1024) / 8, uploadThroughput: (5 * 1024 * 1024) / 8,
  });
  let jsBytes = 0;
  cdp.on("Network.responseReceived", (e) => {
    if (e.type === "Script") scripts.add(e.requestId);
  });
  const scripts = new Set();
  let allBytes = 0;
  cdp.on("Network.loadingFinished", (e) => {
    allBytes += e.encodedDataLength;
    if (scripts.has(e.requestId)) jsBytes += e.encodedDataLength;
  });
  await profileStart(cdp);
  await page.goto(APP, { waitUntil: "load" });
  await page.waitForFunction(() => window.__hydrated, null, { timeout: 60000 });
  if (chats.length) await page.waitForFunction(() => window.__listed, null, { timeout: 60000 });
  await profileStop(cdp);
  await page.waitForTimeout(1500);
  const r = await page.evaluate((seeded) => {
    const fcp = performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0;
    const end = Math.max(window.__hydrated, seeded ? window.__listed : 0);
    const tbt = window.__longtasks
      .filter(([s]) => s >= fcp && s <= end + 50)
      .reduce((n, [, d]) => n + Math.max(0, d - 50), 0);
    return { fcpMs: fcp, lcpMs: window.__lcp, hydratedMs: window.__hydrated, listedMs: seeded ? window.__listed : 0, tbtMs: tbt };
  }, chats.length > 0);
  await context.close();
  return { ...r, jsKB: jsBytes / 1024, allKB: allBytes / 1024 };
}

function bundle(html, root) {
  const srcs = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  let raw = 0, gz = 0, br = 0;
  for (const s of new Set(srcs)) {
    const file = path.join(root, ".next", decodeURIComponent(s.replace(/^\/_next\//, "").split("?")[0]));
    const buf = fs.readFileSync(file);
    raw += buf.length;
    gz += zlib.gzipSync(buf, { level: 9 }).length;
    br += zlib.brotliCompressSync(buf).length;
  }
  return { scripts: new Set(srcs).size, rawKB: raw / 1024, gzipKB: gz / 1024, brotliKB: br / 1024 };
}

function stats(xs) {
  const s = [...xs].sort((a, b) => a - b);
  const mean = s.reduce((a, b) => a + b, 0) / s.length;
  const sd = Math.sqrt(s.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, s.length - 1));
  const mid = s.length / 2;
  const median = s.length % 2 ? s[Math.floor(mid)] : (s[mid - 1] + s[mid]) / 2;
  return { median, mean, ci95: (1.96 * sd) / Math.sqrt(s.length), min: s[0], max: s.at(-1) };
}

function summarize(runs) {
  return Object.fromEntries(Object.keys(runs[0]).map((k) => [k, stats(runs.map((r) => r[k]))]));
}

const SHOW = {
  load: ["fcpMs", "lcpMs", "hydratedMs", "listedMs", "tbtMs", "jsKB"],
  stream: ["scriptPerCommitMs", "commits", "scriptMs", "blockingMs", "maxTaskMs", "lagMs", "saveMs"],
  type: ["keyP50Ms", "keyP90Ms", "keyMeanMs", "scriptPerKeyMs"],
  search: ["openMs", "openPaintMs", "keyP50Ms", "keyMeanMs", "taskMs"],
  switch: ["clickP50Ms", "clickMaxMs", "scriptPerClickMs", "taskPerClickMs"],
};
const fmt = (k, s) => `${k.replace(/Ms$/, "")} ${s.median.toFixed(s.median < 50 ? 1 : 0)} [${s.min.toFixed(0)}–${s.max.toFixed(0)}]`;

async function main() {
  const sides = [{ name: "B", dir: ROOT, url: APP, port: APP_PORT }];
  if (args.base) sides.unshift({ name: "A", dir: path.resolve(args.base), url: `http://127.0.0.1:${APP_PORT + 2}`, port: APP_PORT + 2 });
  for (const sd of sides)
    if (!fs.existsSync(path.join(sd.dir, ".next/BUILD_ID"))) throw new Error(`no production build in ${sd.dir}: run npm run build`);
  const apps = sides.map((sd) =>
    spawn("npx", ["next", "start", "-p", String(sd.port), "-H", "127.0.0.1"], { cwd: sd.dir, stdio: "ignore" }),
  );
  const { server, ctl } = await startFakeServer(MODEL_PORT);
  // About 300 tokens a second, a fast local model; chunks of 3 tokens every 10ms.
  ctl.tokensPerTick = 3;
  ctl.tickMs = 10;
  const out = { label, cpu: CPU, reps: REPS, split: SPLIT, at: new Date().toISOString(), sides: {} };
  for (const sd of sides) out.sides[sd.name] = { dir: sd.dir, scenarios: {} };
  try {
    for (const sd of sides) await waitForHttp(sd.url);
    if (ONLY.includes("bundle"))
      for (const sd of sides) {
        out.sides[sd.name].bundle = bundle(await (await fetch(sd.url)).text(), sd.dir);
        console.log(`bundle ${sd.name}`, Object.entries(out.sides[sd.name].bundle).map(([k, v]) => `${k} ${v.toFixed(0)}`).join(" "));
      }
    // A fresh browser per run keeps one run from leaking memory or caches into the next.
    const fresh = async (fn) => {
      // Playwright's own Chromium by default: system Chrome 159 under playwright-core 1.66 exits
      // about 31 s after launch, which cuts the longer stream runs short. --channel=chrome to try it.
      const b = await chromium.launch({ headless: true, ...(args.channel ? { channel: args.channel } : {}) });
      try { return await fn(b); } finally { await b.close(); }
    };
    const run = { load: (b, sc) => loadRun(b, sc), stream: (b, sc) => streamRun(b, ctl, sc), type: typeRun, search: searchRun, switch: switchRun };
    const chosen = SCENARIOS.filter(
      (s) => ONLY.includes(s.kind) && (SPLIT === "all" || s.split === SPLIT) && (!args.scenario || args.scenario.split(",").includes(s.name)),
    );
    for (const sc of chosen) {
      const runs = Object.fromEntries(sides.map((sd) => [sd.name, []]));
      for (let i = 0; i < REPS; i++)
        for (const sd of i % 2 ? [...sides].reverse() : sides) {
          APP = sd.url;
          runs[sd.name].push(await fresh((b) => run[sc.kind](b, sc)));
        }
      for (const sd of sides) {
        const summary = summarize(runs[sd.name]);
        out.sides[sd.name].scenarios[sc.name] = { kind: sc.kind, split: sc.split, runs: runs[sd.name], summary };
        console.log(`${sides.length > 1 ? sd.name + " " : ""}${sc.name.padEnd(15)} [${sc.split}] ${SHOW[sc.kind].map((k) => fmt(k, summary[k])).join("  ")}`);
      }
      if (sides.length > 1) {
        // Paired: B/A per rep, then the median ratio and how many pairs went the same way.
        const parts = SHOW[sc.kind].map((k) => {
          const r = runs.A.map((a, i) => (a[k] ? runs.B[i][k] / a[k] : 1));
          const med = stats(r).median;
          const agree = r.filter((x) => (med < 1 ? x < 1 : x > 1)).length;
          return `${k.replace(/Ms$/, "")} ${med < 1 ? "" : "+"}${((med - 1) * 100).toFixed(1)}% (${agree}/${r.length})`;
        });
        console.log(`  B/A ${sc.name.padEnd(13)} ${parts.join("  ")}`);
      }
    }
    profileReport();
  } finally {
    for (const a of apps) a.kill();
    server.close();
  }
  fs.mkdirSync(path.join(HERE, "bench/results"), { recursive: true });
  fs.writeFileSync(path.join(HERE, "bench/results", `${label}.json`), JSON.stringify(out, null, 2));
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
