// chat-gate's repeat nudge: a model making the same call over and over is told so.
import { describe, expect, it, vi } from "vitest";

// The gate runs inside pi, which supplies this package; here nothing needs it.
vi.mock("@earendil-works/pi-coding-agent", () => ({ createBashToolDefinition: () => ({}) }));
type Result = { role: string; toolCallId?: string; content: { type: string; text: string }[] };
const gatePath = "../../desktop/agent/chat-gate";
const gate = (await import(/* @vite-ignore */ gatePath)) as {
  repeatCounter(): { call(tool: string, args: unknown): string | undefined; reset(): void };
  nudgeRepeats(pi: { on(event: string, handler: (e: object) => unknown): void }): void;
};

const notes = (calls: [string, unknown][]) => {
  const counter = gate.repeatCounter();
  return calls.map(([tool, args]) => counter.call(tool, args));
};
const same = (n: number): [string, unknown][] => Array.from({ length: n }, () => ["bash", { command: "ls" }]);

describe("repeatCounter", () => {
  it("speaks up on the 3rd, 5th and 8th identical call in a row", () => {
    const said = notes(same(10)).flatMap((note, i) => (note ? [i + 1] : []));
    expect(said).toEqual([3, 5, 8]);
    expect(notes(same(3))[2]).toMatch(/3 times in a row/);
  });

  it("takes the same arguments in another order as the same call", () => {
    const a = { path: "a", edits: [{ oldText: "x", newText: "y" }] };
    const b = { edits: [{ newText: "y", oldText: "x" }], path: "a" };
    expect(notes([["edit", a], ["edit", b], ["edit", a]])[2]).toBeDefined();
  });

  it("starts again on another call, another tool, or a word from the person", () => {
    expect(notes([...same(2), ["bash", { command: "pwd" }], ...same(2)]).filter(Boolean)).toEqual([]);
    expect(notes([...same(2), ["read", { command: "ls" }], ...same(2)]).filter(Boolean)).toEqual([]);
    const counter = gate.repeatCounter();
    const call = () => counter.call("bash", { command: "ls" });
    call();
    call();
    counter.reset();
    expect([call(), call()]).toEqual([undefined, undefined]);
    expect(call()).toBeDefined();
  });
});

describe("nudgeRepeats", () => {
  function harness() {
    const handlers = new Map<string, (e: object) => unknown>();
    gate.nudgeRepeats({ on: (event, handler) => void handlers.set(event, handler) });
    let n = 0;
    /** One call, run or refused: pi reports both the same way. */
    return {
      call() {
        const toolCallId = `t${++n}`;
        handlers.get("tool_execution_start")!({ toolCallId, toolName: "bash", args: { command: "ls" } });
        const message: Result = { role: "toolResult", toolCallId, content: [{ type: "text", text: "said no" }] };
        const out = handlers.get("message_end")!({ message }) as { message: Result } | undefined;
        return (out?.message ?? message).content.map((c) => c.text);
      },
      says: () => handlers.get("message_start")!({ message: { role: "user", content: [] } }),
    };
  }

  it("adds the note to the result, keeping what was there", () => {
    const pi = harness();
    expect(pi.call()).toEqual(["said no"]);
    pi.call();
    const third = pi.call();
    expect(third[0]).toBe("said no");
    expect(third[1]).toMatch(/something else/);
  });

  it("starts again when the person speaks", () => {
    const pi = harness();
    pi.call();
    pi.call();
    pi.says();
    expect(pi.call()).toEqual(["said no"]);
  });
});
