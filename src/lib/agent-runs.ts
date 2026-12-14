// Agent runs as saved data, with no app around them: used by the page on load (src/lib/agent.ts)
// and when a chats file is read (src/lib/portable.ts).
import type { AgentChat, Message } from "./types";

/** A reply whose run never settled: steps still going or waiting, or no end recorded. */
export function unsettled(m: Message) {
  return (
    m.role === "assistant" &&
    Boolean(m.run || m.steps) &&
    (m.run?.ms === undefined ||
      Boolean(m.steps?.some((s) => s.type === "tool" && (s.status === "pending" || s.status === "running" || s.approval))))
  );
}

function textOf(m: Message) {
  const text = (m.steps ?? [])
    .flatMap((s) => (s.type === "text" && s.text.trim() ? [s.text] : []))
    .join("\n\n");
  return text || m.content;
}

/** Marks a run that was cut off (the app quit, the window closed or reloaded, pi died) as
 *  interrupted: its open tool steps and approval cards can't finish any more. */
export function interruptRun(m: Message): Message {
  if (!unsettled(m)) return m;
  const steps = m.steps?.map((s) =>
    s.type === "tool" && (s.status === "pending" || s.status === "running" || s.approval)
      ? { ...s, status: "interrupted" as const, approval: undefined }
      : s,
  );
  return { ...m, steps, content: textOf({ ...m, steps }), run: { startedAt: m.createdAt, ...m.run, interrupted: true } };
}

/** An agent chat from a file: its approval mode only. What was allowed ("in this chat", network)
 *  was the sender's decision, and their pi session file is on their machine. */
export function agentFromFile(agent: AgentChat): AgentChat {
  return { mode: agent.mode };
}
