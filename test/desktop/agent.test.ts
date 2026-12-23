// desktop/lib/agent.mjs against a stand-in `pi` that speaks just enough of its RPC mode: which
// user messages the page hears about as read, and what Stop hands back. (The real pi's behaviour
// these rely on: a steer is echoed as a user message when the model is about to read it, and
// clear_queue returns what wasn't.)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Event = { type: string; [key: string]: unknown };
type Runner = {
  start(chatId: string, options: object): unknown;
  prompt(chatId: string, message: string): Promise<{ disposition: string }>;
  abort(chatId: string): Promise<string[]>;
  stopAll(): Promise<unknown>;
  request(chatId: string, command: object): Promise<{ data: unknown }>;
};
const { AgentRunner } = (await import("../../desktop/lib/agent.mjs")) as unknown as {
  AgentRunner: new (options: object) => Runner;
};

// Steer texts tell the stand-in what to do: "read:…" is read at once, "settle:…" arrives just as
// the run ends, anything else stays queued.
const FAKE_PI = `#!/usr/bin/env node
let queue = [], log = [];
const out = (r) => process.stdout.write(JSON.stringify(r) + "\\n");
const user = (text) => out({ type: "message_start", message: { role: "user", content: [{ type: "text", text }] } });
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let i;
  while ((i = buffer.indexOf("\\n")) !== -1) {
    const c = JSON.parse(buffer.slice(0, i));
    buffer = buffer.slice(i + 1);
    const reply = (data) => out({ type: "response", id: c.id, command: c.type, success: true, data });
    log.push(c.type);
    if (c.type === "prompt") { reply({ disposition: "started" }); out({ type: "agent_start" }); user(c.message); }
    if (c.type === "steer") {
      reply({ disposition: "queued" });
      if (c.message.startsWith("read:")) user(c.message);
      else {
        queue.push(c.message);
        if (c.message.startsWith("settle:")) out({ type: "agent_settled", aborted: false });
      }
    }
    if (c.type === "clear_queue") { reply({ steering: queue, followUp: [] }); queue = []; }
    if (c.type === "abort") { reply(); out({ type: "agent_settled", aborted: true }); }
    if (c.type === "get_state") reply({ log });
  }
});
`;

let dir: string;
let runner: Runner;
let events: Event[];
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "chat-app-agent-test-"));
  const piPath = path.join(dir, "pi");
  fs.writeFileSync(piPath, FAKE_PI, { mode: 0o755 });
  events = [];
  runner = new AgentRunner({
    piPath,
    agentDir: path.join(dir, "agent"),
    sessionDir: path.join(dir, "sessions"),
    env: { PATH: `${path.dirname(process.execPath)}:${process.env.PATH}` },
    onEvent: (_chat: string, event: Event) => events.push(event),
  });
  runner.start("c1", { folder: dir, model: { baseUrl: "http://127.0.0.1:1/v1", model: "m" } });
});
afterEach(async () => {
  await runner.stopAll();
  fs.rmSync(dir, { recursive: true, force: true });
});

const seen = (type: string) => events.filter((e) => e.type === type);
const until = (check: () => unknown) => vi.waitFor(() => expect(check()).toBeTruthy(), { timeout: 4000 });
/** What the stand-in was sent, once it has answered everything before this. */
const log = async () => ((await runner.request("c1", { type: "get_state" })).data as { log: string[] }).log;

describe("steers", () => {
  it("says when a steer is read, and not for the run's own message", async () => {
    await runner.prompt("c1", "go");
    await until(() => seen("start").length);
    await runner.prompt("c1", "read: this");
    await until(() => seen("steer-read").length);
    expect(seen("steer-read")).toEqual([{ type: "steer-read", text: "read: this" }]);
  });

  it("steers, rather than prompting twice, before pi has said the run started", async () => {
    await Promise.all([runner.prompt("c1", "go"), runner.prompt("c1", "and this")]);
    expect(await log()).toEqual(["prompt", "steer", "get_state"]);
  });

  it("sends a steer that missed the run as the next message, without ending the run", async () => {
    await runner.prompt("c1", "go");
    await runner.prompt("c1", "settle: too late");
    await until(() => seen("steer-read").length);
    expect(seen("settled")).toEqual([]);
    expect((await log()).slice(0, 4)).toEqual(["prompt", "steer", "clear_queue", "prompt"]);
  });
});

describe("Stop", () => {
  it("clears the queue first and returns what was never read", async () => {
    await runner.prompt("c1", "go");
    await runner.prompt("c1", "read: this");
    await runner.prompt("c1", "later");
    await expect(runner.abort("c1")).resolves.toEqual(["later"]);
    await until(() => seen("settled").length);
    expect(seen("settled")[0]).toMatchObject({ aborted: true });
    expect((await log()).slice(3, 5)).toEqual(["clear_queue", "abort"]);
  });
});
