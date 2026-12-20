import { describe, expect, it } from "vitest";
import { chartSchema, choicesSchema, stepsSchema, variantsSchema, WIDGET_SCHEMAS } from "@/lib/gen-ui/schemas";
import { fenceKey, historyText, isToolPart, pageToolText, stateText, toolName, type ToolPart } from "@/lib/gen-ui/parts";
import { genUITools } from "@/lib/gen-ui/tools";
import type { MessagePart } from "@/lib/types";
import { msg } from "../helpers";

describe("widget schemas", () => {
  const variant = (name: string) => ({ name, caption: `${name} caption` });

  it("takes two to eight variants", () => {
    expect(variantsSchema.safeParse({ variants: [variant("A")] }).success).toBe(false);
    expect(variantsSchema.safeParse({ variants: [variant("A"), variant("B")] }).success).toBe(true);
    expect(variantsSchema.safeParse({ variants: Array.from({ length: 9 }, (_, i) => variant(`V${i}`)) }).success).toBe(false);
    expect(variantsSchema.safeParse({ variants: [variant("A"), { name: "B" }] }).success).toBe(false); // caption needed
  });

  it("takes two to eight choices", () => {
    expect(choicesSchema.safeParse({ question: "Q?", options: [{ label: "Yes" }] }).success).toBe(false);
    expect(choicesSchema.safeParse({ question: "Q?", options: [{ label: "Yes" }, { label: "No" }], multi: true }).success).toBe(true);
    expect(choicesSchema.safeParse({ options: [{ label: "Yes" }, { label: "No" }] }).success).toBe(false);
  });

  it("takes charts of one to sixty numeric rows, of a known kind", () => {
    const row = { label: "Mon", value: 3 };
    expect(chartSchema.safeParse({ kind: "bar", rows: [row] }).success).toBe(true);
    expect(chartSchema.safeParse({ kind: "pie", rows: [row] }).success).toBe(false);
    expect(chartSchema.safeParse({ kind: "line", rows: [] }).success).toBe(false);
    expect(chartSchema.safeParse({ kind: "line", rows: Array(61).fill(row) }).success).toBe(false);
    expect(chartSchema.safeParse({ kind: "dot", rows: [{ label: "Mon", value: "3" }] }).success).toBe(false);
  });

  it("takes one to twenty steps", () => {
    expect(stepsSchema.safeParse({ steps: [] }).success).toBe(false);
    expect(stepsSchema.safeParse({ steps: [{ text: "Do it" }] }).success).toBe(true);
    expect(stepsSchema.safeParse({ steps: Array(21).fill({ text: "x" }) }).success).toBe(false);
  });

  it("has a show_<type> tool for every widget type", () => {
    expect(Object.keys(genUITools).sort()).toEqual(Object.keys(WIDGET_SCHEMAS).map((t) => `show_${t}`).sort());
  });
});

const toolPart = (type: string, input: unknown, toolCallId = "call1", output?: unknown) =>
  ({ type, toolCallId, state: "output-available", input, output }) as unknown as ToolPart;

describe("tool parts", () => {
  it("knows tool parts and their names", () => {
    expect(isToolPart({ type: "text", text: "x" } as MessagePart)).toBe(false);
    const p = toolPart("tool-show_chart", {});
    expect(isToolPart(p)).toBe(true);
    expect(toolName(p)).toBe("show_chart");
    const dyn = { ...toolPart("dynamic-tool", {}), toolName: "widgets_act" } as ToolPart;
    expect(isToolPart(dyn)).toBe(true);
    expect(toolName(dyn)).toBe("widgets_act");
  });

  it("fenceKey is stable and differs for different fences", () => {
    expect(fenceKey('{"type":"steps"}')).toBe(fenceKey('{"type":"steps"}'));
    expect(fenceKey('{"type":"steps"}')).not.toBe(fenceKey('{"type":"chart"}'));
    expect(fenceKey("")).toMatch(/^ui:[0-9a-z]+$/);
  });

  it("pageToolText keeps what the model needs and drops undo", () => {
    expect(pageToolText({ said: "Checked step 2", undo: { big: true } })).toBe('{"said":"Checked step 2"}');
    expect(pageToolText(undefined)).toBe("null");
    expect(pageToolText("done")).toBe('"done"');
  });
});

describe("stateText: what the person did in a widget", () => {
  const steps = { steps: [{ text: "Preheat" }, { text: "Mix" }, { text: "Bake" }] };

  it.each([
    ["variants", { variants: [{ name: "Bold" }, { name: "Calm" }] }, 1, 'The person has "Calm" open.'],
    ["choices", {}, ["Yes", "Maybe"], 'The person picked: "Yes", "Maybe".'],
    ["steps", steps, [0, 2], 'The person checked 2 of 3: "Preheat", "Bake".'],
    ["steps", steps, [], "The person checked 0 of 3."],
    ["chart", {}, { zoom: 2 }, 'Its state: {"zoom":2}.'],
  ])("%s", (type, input, state, out) => expect(stateText(type, input, state)).toBe(out));

  it("says nothing for no state, or state of the wrong shape (it can come from a file)", () => {
    expect(stateText("choices", {}, undefined)).toBeUndefined();
    expect(stateText("choices", {}, null)).toBeUndefined();
    expect(stateText("choices", {}, [])).toBeUndefined();
    expect(stateText("choices", {}, "Yes")).toBeUndefined();
    expect(stateText("steps", steps, "0")).toBeUndefined();
    expect(stateText("variants", { variants: [] }, 5)).toBeUndefined();
    expect(stateText("steps", steps, [7])).toBe("The person checked 0 of 3.");
  });
});

describe("historyText", () => {
  it("writes tool widgets as ```ui fences, with the person's state, and page-tool lines", () => {
    const m = msg({
      role: "assistant",
      content: "ignored when there are parts",
      parts: [
        { type: "text", text: "Pick one:" },
        toolPart("tool-show_choices", { question: "Q?", options: [{ label: "A" }, { label: "B" }] }, "c1"),
        toolPart("tool-widgets_act", { ref: "x" }, "c2", { said: "Checked step 1" }),
        toolPart("tool-show_steps", undefined, "c3"),
        { type: "text", text: "  " },
      ] as MessagePart[],
      widgetState: { c1: ["A"] },
    });
    expect(historyText(m, m.content)).toBe(
      'Pick one:\n\n```ui\n{"type":"choices","question":"Q?","options":[{"label":"A"},{"label":"B"}]}\n```\n(The person picked: "A".)\n\n(Checked step 1)',
    );
  });

  it("adds state after inline ```ui fences in the text", () => {
    const body = '{"type":"steps","steps":[{"text":"One"},{"text":"Two"}]}\n';
    const text = "Do this:\n```ui\n" + body + "```\nThen rest.";
    const m = msg({ role: "assistant", content: text, widgetState: { [fenceKey(body)]: [1] } });
    expect(historyText(m, text)).toBe('Do this:\n```ui\n' + body + '```\n(The person checked 1 of 2: "Two".)\nThen rest.');
  });

  it("leaves text alone with no state, or a fence that isn't JSON", () => {
    const text = "```ui\nnot json\n```";
    expect(historyText(msg({ role: "assistant", content: text }), text)).toBe(text);
    expect(historyText(msg({ role: "assistant", content: text, widgetState: { a: 1 } }), text)).toBe(text);
  });
});
