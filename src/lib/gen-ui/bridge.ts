"use client";
// The widget bridge: UI SDK's agent, scoped to the widgets in replies (each inside a
// [data-gen-ui] element, see WidgetRoot). Two paths:
// - Report: what the person changed in a widget since the last turn goes into the next user turn.
// - Act (Tools mode): the model reads and changes the newest widgets in place, through browser-run
//   AI SDK tools, since our streamText runs in the page.
import { tool } from "ai";
import { z } from "zod";
import { createAgent, type AgentComponent, type ObservedChange } from "@ui-sdk/react/agent";
import { elementOf } from "@ui-sdk/react/observe";
import { sendable } from "../compact";
import type { ChatMessage } from "../attachments";
import { getState } from "../store";
import { pageToolText } from "./parts";
import type { Message } from "../types";

const ROOT = "[data-gen-ui]";

function rootOf(ref: string): HTMLElement | null {
  try {
    return elementOf(ref)?.closest<HTMLElement>(ROOT) ?? null;
  } catch {
    return null;
  }
}

// Steps run only while one of our tool calls is acting, only on widgets, and never on what a page
// marks for a person.
let acting = false;
const agent =
  typeof window === "undefined"
    ? null
    : createAgent({ allow: (step) => acting && !step.confirm && rootOf(step.ref) !== null, timeout: 10_000 });

// ── Report ──────────────────────────────────────────────────────────────────────────────────────

type Noted = { messageId: string; ref: string; key: string; label?: string; previous: unknown; value: unknown };
const noted: Noted[] = [];
// What was said with each message, by its id: later sends say it again, so the history they share
// with this one reads the same (local servers reuse their work only that far). Kept while the page
// is open.
const saidWith = new Map<string, Noted[]>();

/** A value as the person sees it: an item's label (a tab's name) rather than its value. */
function shown(ref: string, value: unknown, entry?: AgentComponent) {
  const items = entry?.items ?? agent?.snapshot().find((c) => c.ref === ref)?.items;
  const item = items?.find((i) => i.value === value);
  return item ? item.label : value;
}

agent?.subscribe((change: ObservedChange) => {
  if (change.source === "agent" || change.source === "programmatic") return;
  if (!["value", "checked", "pressed"].includes(change.key)) return;
  const root = rootOf(change.ref);
  // A pick in Choices is sent as the person's message already.
  if (!root || root.dataset.genUi === "choices" || !root.dataset.messageId) return;
  const same = noted.find((n) => n.ref === change.ref && n.key === change.key);
  const value = shown(change.ref, change.value);
  if (same) same.value = value;
  else
    noted.push({
      messageId: root.dataset.messageId,
      ref: change.ref,
      key: change.key,
      label: change.label,
      previous: shown(change.ref, change.previous),
      value,
    });
});

function changeText(n: Pick<Noted, "key" | "label" | "previous" | "value">) {
  const name = n.label ? `"${n.label}"` : "a widget";
  if (n.key === "checked" || n.key === "pressed") return `${n.value ? "checked" : "unchecked"} ${name}`;
  return `switched ${name} from "${n.previous}" to "${n.value}"`;
}

/** The history for a model call, with what the person changed in this chat's widgets since the
 *  last turn added to the newest user turn, in a few words, and to the earlier turns that said so
 *  before. Takes the new changes off the queue, unless `peek` (the side chat, which only reads).
 *  `history` is one entry per message that's sent (`sendable` in compact.ts). */
export function withWidgetChanges(history: ChatMessage[], messages: Message[], peek = false) {
  const ids = new Set(peek ? [] : messages.map((m) => m.id));
  const mine = noted.filter((n) => ids.has(n.messageId) && n.previous !== n.value);
  for (let i = noted.length - 1; i >= 0; i--) if (ids.has(noted[i].messageId)) noted.splice(i, 1);
  const sent = sendable(messages);
  const newest = sent.at(-1);
  if (mine.length && newest?.role === "user") saidWith.set(newest.id, [...(saidWith.get(newest.id) ?? []), ...mine]);
  return history.map((entry, i) => {
    const said = saidWith.get(sent[i]?.id);
    if (!said || entry.role !== "user") return entry;
    const text = `(Since your last reply, in the widgets above I ${said.map(changeText).join("; ")}.)`;
    return { ...entry, content: `${entry.content}\n\n${text}` };
  });
}

// ── Act ─────────────────────────────────────────────────────────────────────────────────────────

/** The widget roots of the newest reply that has any. Older replies stay out of the model's reach,
 *  so a name like "Pie" can't fit two widgets. */
function scope() {
  const roots = [...document.querySelectorAll<HTMLElement>(ROOT)];
  const newest = roots.at(-1)?.dataset.messageId;
  return { inScope: roots.filter((r) => r.dataset.messageId === newest), outOfScope: roots.filter((r) => r.dataset.messageId !== newest) };
}

/** The bridge's snapshot of the newest widgets, trimmed for a small model. */
function widgetSnapshot(inScope: HTMLElement[]) {
  return (agent?.snapshot() ?? []).filter((c) => {
    if (c.offPage || c.ref === "closed" || c.ref === "more") return false;
    const root = rootOf(c.ref);
    return root !== null && inScope.includes(root);
  });
}

function compact(c: AgentComponent) {
  const { ref, component, label, value, checked, pressed, items, actions } = c;
  return { ref, component, label, value, checked, pressed, items, actions };
}

/** What a widget-changing call says it did, and how to put it back, saved as its tool output. */
export type ActOutput = {
  ok: boolean;
  error?: string;
  /** "switched "Chart types" from "Bar" to "Pie"", for the line under the reply and the history. */
  said?: string;
  /** Each widget's saved state before the call, by the reply it's in. */
  undo?: { messageId: string; key: string; before: unknown }[];
};

function stateOf(messageId: string, key: string) {
  for (const c of getState().chats) {
    const m = c.messages.find((m) => m.id === messageId);
    if (m) return m.widgetState?.[key];
  }
}

async function act(steps: { ref: string; action: string; args?: unknown[] }[], signal?: AbortSignal): Promise<ActOutput> {
  if (!agent) return { ok: false, error: "No widgets here." };
  const { inScope, outOfScope } = scope();
  if (!inScope.length) return { ok: false, error: "There are no widgets on screen to change." };
  const before = new Map(inScope.map((r) => [r, stateOf(r.dataset.messageId!, r.dataset.widgetKey!)]));
  const entries = widgetSnapshot(inScope);
  const changes: Noted[] = [];
  const pressed: string[] = [];
  const stop = agent.subscribe((change) => {
    if (change.source !== "agent" || !["value", "checked", "pressed"].includes(change.key)) return;
    const entry = entries.find((e) => e.ref === change.ref);
    changes.push({
      messageId: "",
      ref: change.ref,
      key: change.key,
      label: change.label,
      previous: shown(change.ref, change.previous, entry),
      value: shown(change.ref, change.value, entry),
    });
  });
  // Hide older widgets for the length of the call; the bridge reads the mark as it resolves names.
  outOfScope.forEach((r) => r.setAttribute("data-agent-hidden", ""));
  acting = true;
  try {
    const result = await agent.act({ steps }, { signal });
    // Let the store's update reach the widgets before reading their state back.
    await new Promise((r) => setTimeout(r, 50));
    const changed = [...before].filter(([r, was]) => stateOf(r.dataset.messageId!, r.dataset.widgetKey!) !== was);
    const undo = changed.map(([r, was]) => ({ messageId: r.dataset.messageId!, key: r.dataset.widgetKey!, before: was }));
    // A Choices button has no value of its own: its saved pick says what was pressed.
    for (const [r] of changed) {
      const now = stateOf(r.dataset.messageId!, r.dataset.widgetKey!);
      if (r.dataset.genUi === "choices" && Array.isArray(now)) pressed.push(`picked ${now.map((l) => `"${l}"`).join(", ")}`);
    }
    const said = [...changes.filter((c) => c.previous !== c.value).map(changeText), ...pressed].join("; ") || undefined;
    return {
      ok: result.ok,
      ...(result.error && { error: result.error.message }),
      ...(said && { said: said.charAt(0).toUpperCase() + said.slice(1) }),
      ...(undo.length && { undo }),
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  } finally {
    acting = false;
    stop();
    outOfScope.forEach((r) => r.removeAttribute("data-agent-hidden"));
  }
}

/** Whether any widget is on screen for the model to change. */
export function hasWidgets() {
  return typeof document !== "undefined" && document.querySelector(ROOT) !== null;
}

/** The bridge as AI SDK tools whose execute runs in this page. */
export const widgetTools = {
  widgets_snapshot: tool({
    description:
      "List the controls of the widgets already on screen (tabs, choice buttons, checkboxes): each one's ref, label, current value or checked state, items and actions. Only needed when you can't name what to change.",
    inputSchema: z.object({}),
    execute: async () => {
      const { inScope } = scope();
      return { components: widgetSnapshot(inScope).map(compact) };
    },
  }),
  widgets_act: tool({
    description:
      'Change a widget already on screen, the way the person would, instead of showing a new one: switch a tab, pick a choice, check a step. Name each control by its label or the item\'s text. Examples: show the "Pie" tab: {"steps":[{"ref":"Pie","action":"press"}]}. Pick a choice: {"steps":[{"ref":"<option label>","action":"press"}]}. Check a step: {"steps":[{"ref":"<step text>","action":"setChecked","args":[true]}]}.',
    inputSchema: z.object({
      steps: z
        .array(
          z.object({
            ref: z.string().describe("The control's label, an item's text, or a ref from widgets_snapshot"),
            action: z.string().describe("press, setValue or setChecked"),
            args: z.array(z.unknown()).optional(),
          }),
        )
        .min(1),
    }),
    execute: ({ steps }, { abortSignal }) => act(steps, abortSignal),
    toModelOutput: ({ output }) => ({ type: "text", value: pageToolText(output) }),
  }),
};

/** The prompt for changing widgets. It goes at the front of the request, so it never changes; what
 *  is on screen goes at the end (withWidgetsOnScreen). */
export const ACT_PROMPT = `Widgets you showed earlier are still on screen, and you can change them in place with widgets_act. When the person asks to see or change something in one ("show me Pie" when Pie is one of the tabs, "pick Wednesday", "tick the first step"), call widgets_act instead of answering in words or showing a new widget, then say in one short sentence what you changed. The app lists the controls on screen after the person's newest message.`;

/** One control on screen in a few words, like `tabs "Charts": Bar (open), Line, Pie`. */
function controlLine(c: AgentComponent) {
  const name = c.label ? ` "${c.label}"` : "";
  if (c.items?.length) return `${c.component}${name}: ${c.items.map((i) => (i.value === c.value ? `${i.label} (open)` : i.label)).join(", ")}`;
  if ("checked" in c) return `${c.component}${name}: ${c.checked ? "checked" : "not checked"}`;
  if ("pressed" in c) return `${c.component}${name}: ${c.pressed ? "on" : "off"}`;
  return `${c.component}${name}`;
}

/** The request's messages with the newest widgets' controls listed after the newest user turn, so a
 *  small model can name one without looking first. Not at the front, where each change would make a
 *  local server read the whole chat again; not as a system message, which some chat templates
 *  refuse in the middle. */
export function withWidgetsOnScreen(messages: ChatMessage[]): ChatMessage[] {
  const controls = widgetSnapshot(scope().inScope).filter((c) => c.actions.length);
  const listed = controls.slice(0, 24).map((c) => `- ${controlLine(c)}`).join("\n");
  const at = messages.findLastIndex((m) => m.role === "user");
  if (!listed || at < 0) return messages;
  const content = `${messages[at].content}\n\n(Added by the app. Widgets on screen now:\n${listed})`;
  return messages.with(at, { ...messages[at], content });
}
