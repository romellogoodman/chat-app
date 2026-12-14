// The widget kit's contract: one zod schema per widget, shared by the tools (Tools mode) and the
// ```ui fences (Inline JSON mode). Flat shapes with every field described, for small local models.
import { z } from "zod";

export const variantsSchema = z.object({
  title: z.string().optional().describe("A few words naming what the variants are of"),
  variants: z
    .array(
      z.object({
        name: z.string().describe("One to three words; the tab label"),
        caption: z.string().describe("One sentence: what this variant does and when it fits"),
        preview: z
          .string()
          .optional()
          .describe("The variant itself, shown in a frame: the headline, line, name or short snippet, as markdown"),
        swatches: z.array(z.string()).optional().describe("CSS colors, when the variant is a palette"),
      }),
    )
    .min(2)
    .max(8)
    .describe("Two to eight distinct directions"),
});

export const choicesSchema = z.object({
  question: z.string().describe("The decision, as a short question"),
  options: z
    .array(
      z.object({
        label: z.string().describe("The answer as the reader would say it"),
        detail: z.string().optional().describe("A few words on what it means"),
      }),
    )
    .min(2)
    .max(8),
  multi: z.boolean().optional().describe("True when the reader may pick more than one"),
});

export const chartSchema = z.object({
  title: z.string().optional(),
  kind: z.enum(["bar", "line", "dot"]).describe("bar to compare amounts, line for change over an ordered series, dot to compare values near each other"),
  unit: z.string().optional().describe("Unit of the values, like %, ms or $"),
  rows: z
    .array(
      z.object({
        label: z.string().describe("The category, or the point on the x axis for a line"),
        value: z.number(),
        group: z.string().optional().describe("Series name, when comparing several series"),
      }),
    )
    .min(1)
    .max(60),
});

export const stepsSchema = z.object({
  title: z.string().optional(),
  steps: z
    .array(
      z.object({
        text: z.string().describe("One action, imperative"),
        detail: z.string().optional().describe("A short note: a command, a value, a why"),
      }),
    )
    .min(1)
    .max(20),
});

export type VariantsInput = z.infer<typeof variantsSchema>;
export type ChoicesInput = z.infer<typeof choicesSchema>;
export type ChartInput = z.infer<typeof chartSchema>;
export type StepsInput = z.infer<typeof stepsSchema>;

/** By the name a ```ui fence gives in "type"; the tool is show_<type>. */
export const WIDGET_SCHEMAS = {
  variants: variantsSchema,
  choices: choicesSchema,
  chart: chartSchema,
  steps: stepsSchema,
} as const;

export type WidgetType = keyof typeof WIDGET_SCHEMAS;
