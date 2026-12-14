"use client";
// The widget bridge: UI SDK's agent, scoped to the widgets in replies (each inside a
// [data-gen-ui] element, see WidgetRoot). Report: what the person changed in a widget since the
// last turn goes into the next user turn.
import { createAgent, type AgentComponent, type ObservedChange } from "@ui-sdk/react/agent";
import { elementOf } from "@ui-sdk/react/observe";
import type { ChatMessage } from "../attachments";
import type { Message } from "../types";

const ROOT = "[data-gen-ui]";

function rootOf(ref: string): HTMLElement | null {
  try {
    return elementOf(ref)?.closest<HTMLElement>(ROOT) ?? null;
  } catch {
    return null;
  }
}

// Nothing acts through the bridge yet; it only listens.
const agent = typeof window === "undefined" ? null : createAgent({ allow: () => false });

// ── Report ──────────────────────────────────────────────────────────────────────────────────────

type Noted = { messageId: string; ref: string; key: string; label?: string; previous: unknown; value: unknown };
const noted: Noted[] = [];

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
 *  last turn added to the newest user turn, in a few words. Takes those changes off the queue. */
export function withWidgetChanges(history: ChatMessage[], messages: Message[]) {
  const ids = new Set(messages.map((m) => m.id));
  const mine = noted.filter((n) => ids.has(n.messageId) && n.previous !== n.value);
  for (let i = noted.length - 1; i >= 0; i--) if (ids.has(noted[i].messageId)) noted.splice(i, 1);
  const last = history.at(-1);
  if (!mine.length || last?.role !== "user") return history;
  const text = `(Since your last reply, in the widgets above I ${mine.map(changeText).join("; ")}.)`;
  return [...history.slice(0, -1), { ...last, content: `${last.content}\n\n${text}` }];
}
