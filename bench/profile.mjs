// CPU profile of one streaming run: self time by script and by function (names are minified in a
// production build, so read them together with the script). Needs a fresh `npm run build`.
//   node bench/profile.mjs [scenario]
import { spawn } from "node:child_process";
import path from "node:path";
import { chromium } from "playwright-core";
import { END, makeHistory, makeReply, tokenize } from "./content.mjs";
import { startFakeServer } from "./fake-server.mjs";

const name = process.argv[2] ?? "long-reply";
const sc = { "long-reply": { seed: 11, tokens: 4000, history: 0 }, "long-history": { seed: 23, tokens: 3000, history: 60 } }[name];
const ROOT = path.resolve(import.meta.dirname, "..");
const APP = "http://127.0.0.1:3999";
const app = spawn("npx", ["next", "start", "-p", "3999", "-H", "127.0.0.1"], { cwd: ROOT, stdio: "ignore" });
const { server, ctl } = await startFakeServer(3998);
ctl.tokensPerTick = 3;
ctl.tickMs = 10;
try {
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(APP)).ok) break; } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  const now = Date.now();
  const chats = sc.history ? [{ id: "bench", title: "Bench history", messages: makeHistory(sc.seed, sc.history), createdAt: now, updatedAt: now }] : [];
  ctl.next = { content: tokenize(makeReply(sc.seed + 1, sc.tokens) + "\n\n" + END), reasoning: [] };
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addInitScript(`if (location.origin === ${JSON.stringify(APP)}) {
    localStorage.setItem("chat-app:settings", ${JSON.stringify(JSON.stringify({ baseUrl: "http://127.0.0.1:3998/v1", apiKey: "", model: "bench", systemPrompt: "", connection: "browser" }))});
    localStorage.setItem("chat-app:chats", ${JSON.stringify(JSON.stringify(chats))});
  }`);
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await page.goto(APP, { waitUntil: "networkidle" });
  if (sc.history) await page.getByRole("button", { name: "Bench history", exact: true }).click();
  await page.locator("textarea").fill("Write a long answer.");
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.setSamplingInterval", { interval: 200 });
  await cdp.send("Profiler.start");
  await page.locator("textarea").press("Enter");
  await page.waitForFunction((end) => document.body.textContent.includes(end), END, { polling: 100, timeout: 300000 });
  const { profile } = await cdp.send("Profiler.stop");
  await browser.close();
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const self = new Map();
  const dt = profile.timeDeltas;
  profile.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + (dt[i] ?? 0)));
  const byScript = new Map(), byFn = new Map();
  for (const [id, us] of self) {
    const f = byId.get(id).callFrame;
    const script = f.url ? f.url.split("/").pop() : `(${f.functionName || "native"})`;
    byScript.set(script, (byScript.get(script) ?? 0) + us);
    const key = `${f.functionName || "(anon)"} ${script}:${f.lineNumber}:${f.columnNumber}`;
    byFn.set(key, (byFn.get(key) ?? 0) + us);
  }
  const top = (m, n) => [...m].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${(v / 1000).toFixed(0).padStart(7)} ms  ${k}`).join("\n");
  console.log("self time by script\n" + top(byScript, 12) + "\n\nself time by function\n" + top(byFn, 25));
} finally {
  app.kill();
  server.close();
}
process.exit(0);
