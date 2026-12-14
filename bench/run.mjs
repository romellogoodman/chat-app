// Performance benchmark for the chat page, run against the production build.
//
//   npm run build && node bench/run.mjs [label] [--reps=5] [--only=stream,load,bundle] [--cpu=4]
//
// Starts `next start` and a fake OpenAI-compatible SSE server, drives system Chrome with
// playwright-core, and writes bench/results/<label>.json. See bench/README for the scenarios.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { chromium } from "playwright-core";
import { END, makeHistory, makeReply, tokenize } from "./content.mjs";
import { startFakeServer } from "./fake-server.mjs";

const args = Object.fromEntries(
  process.argv.slice(2).filter((a) => a.startsWith("--")).map((a) => a.slice(2).split("=")),
);
const label = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? "run";
const REPS = Number(args.reps ?? 5);
const CPU = Number(args.cpu ?? 4);
const ONLY = (args.only ?? "stream,load,bundle").split(",");
const APP_PORT = 3999;
const MODEL_PORT = 3998;
const ROOT = path.resolve(import.meta.dirname, "..");
const APP = `http://127.0.0.1:${APP_PORT}`;

// Tuning scenarios ("train") and one held-out scenario ("test") with different content and shape,
// checked only in aggregate to make sure a change isn't fitted to the tuning cases.
const SCENARIOS = [
  { name: "long-reply", split: "train", seed: 11, tokens: 4000, history: 0 },
  { name: "long-history", split: "train", seed: 23, tokens: 3000, history: 60 },
  { name: "heldout", split: "test", seed: 97, tokens: 3500, history: 40, tables: true, reasoning: 400 },
];

function fillerChats(n) {
  const now = Date.now();
  return Array.from({ length: n }, (_, i) => ({
    id: `f${i}`,
    title: `Earlier chat ${i + 1}`,
    messages: [
      { id: `f${i}u`, role: "user", content: "hello", createdAt: now - i * 3_600_000 },
      { id: `f${i}a`, role: "assistant", content: "Hi! How can I help?", createdAt: now - i * 3_600_000, model: "bench" },
    ],
    createdAt: now - i * 3_600_000,
    updatedAt: now - i * 3_600_000 - 1,
  }));
}

function seedScript(chats) {
  const settings = { baseUrl: `http://127.0.0.1:${MODEL_PORT}/v1`, apiKey: "", model: "bench", systemPrompt: "", connection: "browser" };
  return `(() => {
    if (location.origin !== ${JSON.stringify(APP)}) return;
    localStorage.setItem("chat-app:settings", ${JSON.stringify(JSON.stringify(settings))});
    localStorage.setItem("chat-app:chats", ${JSON.stringify(JSON.stringify(chats))});
  })()`;
}

// React calls a devtools hook on every commit, production builds included.
const HOOK = `(() => {
  window.__commits = 0;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, isDisabled: false, renderers: new Map(),
    inject() { return 1; }, checkDCE() {}, onScheduleFiberRoot() {},
    onCommitFiberRoot() { window.__commits++; }, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
  };
  window.__longtasks = [];
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__longtasks.push([e.startTime, e.duration]); })
    .observe({ type: "longtask", buffered: true });
})()`;

const LOAD_PROBE = `(() => {
  window.__lcp = 0;
  new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__lcp = e.startTime; })
    .observe({ type: "largest-contentful-paint", buffered: true });
  const tick = () => {
    const t = document.querySelector("textarea");
    if (t && Object.keys(t).some((k) => k.startsWith("__reactFiber"))) window.__hydrated = performance.now();
    else requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})()`;

async function waitForHttp(url, ms = 30000) {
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

async function streamRun(browser, ctl, sc) {
  const chats = fillerChats(40);
  const history = sc.history ? makeHistory(sc.seed, sc.history) : null;
  if (history)
    chats.unshift({ id: "bench", title: "Bench history", messages: history, createdAt: Date.now(), updatedAt: Date.now() });
  const reply = makeReply(sc.seed + 1, sc.tokens, { tables: sc.tables }) + "\n\n" + END;
  ctl.next = {
    content: tokenize(reply),
    reasoning: sc.reasoning ? tokenize(makeReply(sc.seed + 2, sc.reasoning).replace(/```/g, "")) : [],
  };
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addInitScript(seedScript(chats));
  await context.addInitScript(HOOK);
  const page = await context.newPage();
  page.on("crash", () => console.error("page crashed"));
  page.on("pageerror", (e) => console.error("pageerror", e.message));
  const cdp = await context.newCDPSession(page);
  await cdp.send("Performance.enable");
  await page.goto(APP, { waitUntil: "networkidle" });
  if (history) {
    await page.getByRole("button", { name: "Bench history", exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll("pre").length > 3);
  }
  await page.locator("textarea").fill("Write a long answer.");
  await page.waitForTimeout(300);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
  const before = await metrics(cdp);
  const c0 = await page.evaluate(() => window.__commits);
  const lt0 = await page.evaluate(() => window.__longtasks.length);
  const t0 = Date.now();
  await page.locator("textarea").press("Enter");
  await page.waitForFunction((end) => document.body.textContent.includes(end), END, { polling: 100, timeout: 300000 });
  const t1 = Date.now();
  // Let the last render and the debounced save settle, then read the counters.
  await page.waitForTimeout(500);
  const after = await metrics(cdp);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
  const c1 = await page.evaluate(() => window.__commits);
  const lts = await page.evaluate((n) => window.__longtasks.slice(n), lt0);
  await context.close();
  return {
    wallMs: t1 - t0,
    lagMs: Math.max(0, t1 - ctl.doneAt),
    taskMs: (after.TaskDuration - before.TaskDuration) * 1000,
    scriptMs: (after.ScriptDuration - before.ScriptDuration) * 1000,
    layoutMs: (after.LayoutDuration - before.LayoutDuration) * 1000 + (after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000,
    commits: c1 - c0,
    longTasks: lts.length,
    blockingMs: lts.reduce((s, [, d]) => s + Math.max(0, d - 50), 0),
    maxTaskMs: Math.max(0, ...lts.map(([, d]) => d)),
  };
}

async function loadRun(browser, seeded) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  if (seeded) {
    const chats = [
      { id: "bench", title: "Bench history", messages: makeHistory(5, 60), createdAt: Date.now(), updatedAt: Date.now() },
      ...fillerChats(80),
    ];
    await context.addInitScript(seedScript(chats));
  }
  await context.addInitScript(HOOK);
  await context.addInitScript(LOAD_PROBE);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: CPU });
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false, latency: 40, downloadThroughput: (10 * 1024 * 1024) / 8, uploadThroughput: (5 * 1024 * 1024) / 8,
  });
  let jsBytes = 0;
  cdp.on("Network.loadingFinished", (e) => (jsBytes += e.encodedDataLength));
  await page.goto(APP, { waitUntil: "load" });
  await page.waitForFunction(() => window.__hydrated, null, { timeout: 60000 });
  await page.waitForTimeout(1500);
  const r = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    const fcp = performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? 0;
    const tbt = window.__longtasks
      .filter(([s]) => s >= fcp && s <= window.__hydrated + 50)
      .reduce((n, [, d]) => n + Math.max(0, d - 50), 0);
    return { fcpMs: fcp, lcpMs: window.__lcp, hydratedMs: window.__hydrated, domContentLoadedMs: nav.domContentLoadedEventEnd, loadMs: nav.loadEventEnd, tbtMs: tbt };
  });
  await context.close();
  return { ...r, transferKB: jsBytes / 1024 };
}

function bundle(html) {
  const srcs = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  let raw = 0, gz = 0, br = 0;
  for (const s of new Set(srcs)) {
    const file = path.join(ROOT, ".next", decodeURIComponent(s.replace(/^\/_next\//, "").split("?")[0]));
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
  return { median: s[Math.floor(s.length / 2)], mean, ci95: (1.96 * sd) / Math.sqrt(s.length), min: s[0], max: s.at(-1) };
}

function summarize(runs) {
  return Object.fromEntries(Object.keys(runs[0]).map((k) => [k, stats(runs.map((r) => r[k]))]));
}

const fmt = (s) => `${s.median.toFixed(0).padStart(7)} (±${s.ci95.toFixed(0)})`;

async function main() {
  const app = spawn("npx", ["next", "start", "-p", String(APP_PORT), "-H", "127.0.0.1"], { cwd: ROOT, stdio: "ignore" });
  const { server, ctl } = await startFakeServer(MODEL_PORT);
  // About 300 tokens a second, a fast local model; chunks of 3 tokens every 10ms.
  ctl.tokensPerTick = 3;
  ctl.tickMs = 10;
  const out = { label, cpu: CPU, reps: REPS, at: new Date().toISOString() };
  try {
    await waitForHttp(APP);
    if (ONLY.includes("bundle")) {
      out.bundle = bundle(await (await fetch(APP)).text());
      console.log("bundle", JSON.stringify(out.bundle));
    }
    // A fresh browser per run keeps one run from leaking memory or caches into the next.
    const launch = () => chromium.launch({ channel: "chrome", headless: true });
    const fresh = async (fn) => { const b = await launch(); try { return await fn(b); } finally { await b.close(); } };
    if (ONLY.includes("stream")) {
      out.stream = {};
      for (const sc of SCENARIOS.filter((s) => !args.scenario || s.name === args.scenario)) {
        const runs = [];
        for (let i = 0; i < REPS; i++) runs.push(await fresh((b) => streamRun(b, ctl, sc)));
        out.stream[sc.name] = { split: sc.split, runs, summary: summarize(runs) };
        const m = out.stream[sc.name].summary;
        console.log(
          `${sc.name.padEnd(13)} [${sc.split}] wall ${fmt(m.wallMs)} lag ${fmt(m.lagMs)} task ${fmt(m.taskMs)} script ${fmt(m.scriptMs)} commits ${fmt(m.commits)} blocking ${fmt(m.blockingMs)}`,
        );
      }
    }
    if (ONLY.includes("load")) {
      out.load = {};
      for (const seeded of [false, true]) {
        const runs = [];
        for (let i = 0; i < REPS; i++) runs.push(await fresh((b) => loadRun(b, seeded)));
        const name = seeded ? "load-seeded" : "load-empty";
        out.load[name] = { runs, summary: summarize(runs) };
        const m = out.load[name].summary;
        console.log(`${name.padEnd(13)} fcp ${fmt(m.fcpMs)} lcp ${fmt(m.lcpMs)} hydrated ${fmt(m.hydratedMs)} tbt ${fmt(m.tbtMs)} KB ${fmt(m.transferKB)}`);
      }
    }
  } finally {
    app.kill();
    server.close();
  }
  fs.mkdirSync(path.join(ROOT, "bench/results"), { recursive: true });
  fs.writeFileSync(path.join(ROOT, "bench/results", `${label}.json`), JSON.stringify(out, null, 2));
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
