// How much of each request starts the same as the one before. Local servers (llama.cpp, LM Studio,
// Ollama) reuse their work on a prompt only that far, so early text must hold still between turns.
// The requests are the real ones: streamChat with the network stubbed, the messages put together
// as `respond` in chat-app.tsx does (mirrored in `send` below: keep them alike).
// PREFIX_REPORT=/tmp/prefix.txt npm test -- prefix writes the numbers per turn there.
import { appendFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => {
  const state = {
    listener: (() => {}) as (change: Record<string, unknown>) => void,
    controls: [] as Record<string, unknown>[],
    texts: new Map<string, string>(),
  };
  // The bridge starts its UI SDK agent only in a page.
  (globalThis as { window?: object }).window = {};
  return state;
});
const root = vi.hoisted(() => ({ dataset: { genUi: "variants", messageId: "a1", widgetKey: "call1" } }));
vi.mock("@ui-sdk/react/agent", () => ({
  createAgent: () => ({
    snapshot: () => bridge.controls,
    subscribe: (fn: typeof bridge.listener) => {
      bridge.listener = fn;
      return () => {};
    },
  }),
}));
vi.mock("@ui-sdk/react/observe", () => ({ elementOf: () => ({ closest: () => root }) }));
vi.mock("@/lib/project-files", () => ({
  readProjectFiles: async (ids: string[]) => new Map(ids.map((id) => [id, bridge.texts.get(id)!])),
}));

import { toChatMessage, type ChatMessage } from "@/lib/attachments";
import { cutIndex, messageTokens, promptTokens, sendable, summaryText } from "@/lib/compact";
import { contextLength, replyRoom } from "@/lib/context";
import { openingMessages } from "@/lib/memory";
import { withWidgetChanges } from "@/lib/gen-ui/bridge";
import { historyText } from "@/lib/gen-ui/parts";
import { projectContext } from "@/lib/projects";
import { streamChat } from "@/lib/stream";
import type { Message, Project, Settings } from "@/lib/types";

type Body = { messages: { role: string; content?: unknown; tool_calls?: unknown }[]; tools?: unknown };
let bodies: Body[] = [];

beforeEach(() => {
  bodies = [];
  bridge.controls = [];
  bridge.texts.clear();
  vi.stubGlobal("fetch", async (_: unknown, init: { body: string }) => {
    bodies.push(JSON.parse(init.body));
    const chunk = { choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { chatAppDesktop?: unknown }).chatAppDesktop;
});

const settings = (over: Partial<Settings> = {}): Settings =>
  ({
    provider: "lmstudio",
    baseUrl: "http://localhost:1234/v1",
    apiKey: "",
    model: "m",
    connection: "browser",
    interactive: "off",
    systemPrompt: "You are a helpful assistant. Answer in plain words.",
    contextLengths: { m: 8192 },
    ...over,
  }) as Settings;

/** The request as a chat template reads it: the tools, then each message. */
const render = (b: Body) =>
  JSON.stringify(b.tools ?? []) +
  b.messages.map((m) => `<|${m.role}|>\n${JSON.stringify(m.content ?? "")}${JSON.stringify(m.tool_calls ?? "")}\n`).join("");

const shared = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i;
};

/** One send, as respond() builds it. */
async function send(s: Settings, messages: Message[], project: Project | undefined, chat: { summary?: { text: string; upTo: string } }) {
  const visible = sendable(messages);
  let history: ChatMessage[] = visible.map((m) => {
    const message = toChatMessage(m);
    if (m.role !== "assistant") return message;
    return { ...message, content: historyText(m, message.content), ...(m.parts && { reply: m }) };
  });
  history = withWidgetChanges(history, messages);
  let summary = chat.summary;
  let from = summary ? visible.findIndex((m) => m.id === summary!.upTo) + 1 : 0;
  const context = contextLength(s);
  const summaryMessage = () => ({ role: "system", content: summaryText(summary!.text) });
  const counted = () => [...(summary ? [summaryMessage()] : []), ...history.slice(from)];
  const plan = () => (project ? projectContext(project, s, counted()) : null);
  let planned = await plan();
  const squeezed = planned?.items.some((i) => i.pinned && i.status !== "sent");
  const projectTokens = (squeezed && project ? await projectContext(project, s, []) : planned)?.tokens ?? 0;
  const room = Math.max(Math.floor(context / 4), context - promptTokens(s) - projectTokens - replyRoom(context));
  const tokens = history.map(messageTokens);
  const used = tokens.slice(from).reduce((n, t) => n + t, summary ? messageTokens(summaryMessage()) : 0);
  const cut = used > room ? cutIndex(history, tokens, from, room) : from;
  let compacted = false;
  if (cut > from) {
    summary = chat.summary = { text: `Notes on the first ${cut} messages.`, upTo: visible[cut - 1].id };
    from = cut;
    compacted = true;
    planned = await plan();
  }
  const sent: ChatMessage[] = [
    ...openingMessages(s),
    ...(planned?.text ? [{ role: "system", content: planned.text }] : []),
    ...(summary ? [summaryMessage()] : []),
    ...history.slice(from),
  ];
  await streamChat(s, sent, () => {}, new AbortController().signal);
  return { planned, compacted };
}

const words = (seed: number, chars: number) => `${seed} ${"lorem ipsum dolor sit amet ".repeat(chars / 27 + 1)}`.slice(0, chars);

type Turn = { n: number; chars: number; same: number; keep: number; compacted: boolean; listed: number; sent: number; tokens: number };

async function run(name: string, s: Settings, project?: Project, widgets = false) {
  const messages: Message[] = [];
  const chat = {};
  const turns: Turn[] = [];
  let before = "";
  let keep = 0;
  for (let n = 1; n <= 8; n++) {
    messages.push({ id: `u${n}`, role: "user", content: `Question ${words(n, 400)}`, createdAt: n });
    if (widgets && n > 1) {
      // The first reply's widget is on screen; the person switches tabs before turns 4 and 6.
      vi.stubGlobal("document", { querySelector: () => root, querySelectorAll: () => [root] });
      const open = n >= 6 ? "Line" : n >= 4 ? "Pie" : "Bar";
      bridge.controls = [
        {
          ref: "tabs1",
          component: "tabs",
          label: "Chart types",
          value: open,
          items: ["Bar", "Line", "Pie"].map((v) => ({ value: v, label: v })),
          actions: ["press"],
        },
      ];
      if (n === 4 || n === 6)
        bridge.listener({ source: "user", key: "value", ref: "tabs1", label: "Chart types", previous: n === 4 ? "Bar" : "Pie", value: open });
    }
    const at = bodies.length;
    const { planned, compacted } = await send(s, messages, project, chat);
    const now = render(bodies[at]);
    turns.push({
      n,
      chars: now.length,
      same: before ? shared(before, now) : 0,
      keep,
      compacted,
      listed: planned?.items.filter((i) => i.status === "listed").length ?? 0,
      sent: planned?.sent.length ?? 0,
      tokens: planned?.tokens ?? 0,
    });
    before = now;
    // All of this request up to the end of what the person typed should be there next time.
    const typed = JSON.stringify(messages.at(-1)!.content).slice(1, -1);
    keep = now.lastIndexOf(typed) + typed.length;
    const reply: Message = { id: `a${n}`, role: "assistant", content: words(n + 100, 1200), createdAt: n };
    if (widgets && n === 1)
      reply.parts = [
        { type: "text", text: reply.content },
        {
          type: "tool-show_variants",
          toolCallId: "call1",
          state: "output-available",
          input: { variants: [{ name: "Bar", caption: "c" }, { name: "Pie", caption: "c" }] },
          output: "Shown to the person.",
        } as never,
      ];
    messages.push(reply);
  }
  if (process.env.PREFIX_REPORT)
    appendFileSync(
      process.env.PREFIX_REPORT,
      `${name}\n` +
        turns
          .map(
            (t) =>
              `  turn ${t.n}: ${t.chars} chars, same start ${t.same}${t.compacted ? " (summarized)" : ""}` +
              (project ? `; project ${t.tokens} tok, ${t.sent} files sent, ${t.listed} by name` : ""),
          )
          .join("\n") +
        "\n",
    );
  return turns;
}

/** A desktop project folder of these paths, 3 KB each. */
const folderProject = (paths: string[]) => {
  (window as unknown as { chatAppDesktop: unknown }).chatAppDesktop = {
    listProjectFiles: async () => ({ files: paths.map((path) => ({ path, size: 3000 })) }),
    readProjectFile: async () => null,
  };
  return { id: "p", name: "Big", instructions: "Plain words.", files: [], folder: "/x" } as unknown as Project;
};

const bigFolder = () => folderProject(Array.from({ length: 2000 }, (_, i) => `src/components/part-${String(i).padStart(4, "0")}.tsx`));

/** Three pinned files that together nearly fill an 8k window's project share, and 20 others. */
const pinnedProject = () => {
  const files = [
    ...["a", "b", "c"].map((id) => ({ id, name: `${id}.md`, size: 5000, pinned: true, addedAt: 0 })),
    ...Array.from({ length: 20 }, (_, i) => ({ id: `n${i}`, name: `notes-${i}.md`, size: 900, pinned: false, addedAt: 0 })),
  ];
  for (const f of files) bridge.texts.set(f.id, words(1, f.size));
  return { id: "p", name: "Pins", instructions: "Plain words.", files } as unknown as Project;
};

/** Every turn that didn't summarize starts with all of the one before, up to what the person typed. */
function holds(turns: Turn[]) {
  for (const t of turns.slice(1)) if (!t.compacted) expect(t.same, `turn ${t.n}`).toBeGreaterThanOrEqual(t.keep);
}

// Eight turns over 2,000 files take a second or so, more on a busy machine.
describe("the start of each request holds still", { timeout: 30_000 }, () => {
  it("in a plain chat", async () => holds(await run("plain chat, 8k", settings())));

  it("with a memory, before the project's instructions", async () => {
    holds(await run("memory, 8k", settings({ memory: "I live in Lisbon. {{model}}" }), pinnedProject()));
    const system = String(bodies.at(-1)!.messages[0].content);
    const at = (text: string) => system.indexOf(text);
    expect(at("You are a helpful assistant")).toBeLessThan(at("I live in Lisbon"));
    expect(at("I live in Lisbon")).toBeLessThan(at("Project: Pins"));
  });

  it.each([4096, 8192, 32768])("in a project with 2,000 files and a window of %i", async (m) => {
    const turns = await run(`2,000 files, ${m}`, settings({ contextLengths: { m } }), bigFolder());
    holds(turns);
    expect(new Set(turns.map((t) => t.listed)).size).toBe(1);
  });

  it("in a project with pinned files near the limit", async () => {
    const turns = await run("pinned near the limit, 8k", settings(), pinnedProject());
    holds(turns);
    expect(turns.map((t) => t.sent)).toEqual(Array(8).fill(3));
  });

  it("except when a new message is too big to fit beside the project", async () => {
    const usual = await projectContext(pinnedProject(), settings(), [{ role: "user", content: "hi" }]);
    const squeezed = await projectContext(pinnedProject(), settings(), [{ role: "user", content: "x".repeat(16_000) }]);
    expect(usual.sent).toHaveLength(3);
    expect(squeezed.tokens).toBeLessThanOrEqual(8192 - 2048 - 4000);
  });

  it("in Tools mode with widgets on screen", async () => {
    const turns = await run("Tools mode, widgets, 32k", settings({ interactive: "tools", contextLengths: { m: 32768 } }), undefined, true);
    // Turn 2 brings the widget on screen, and with it the tools that change it: once.
    holds(turns.slice(1));
    // The model still learns what's on screen and what the person changed, and no system message
    // comes after the conversation starts.
    const last = bodies.at(-1)!.messages;
    const users = last.filter((m) => m.role === "user").map((m) => String(m.content));
    expect(users[7]).toContain('tabs "Chart types": Bar, Line (open), Pie');
    expect(users.filter((u) => u.includes("Widgets on screen now"))).toHaveLength(1);
    expect(users[3]).toContain('switched "Chart types" from "Bar" to "Pie"');
    expect(users[5]).toContain('switched "Chart types" from "Pie" to "Line"');
    const roles = last.map((m) => m.role);
    expect(roles.lastIndexOf("system")).toBeLessThan(roles.indexOf("user"));
  });
});
