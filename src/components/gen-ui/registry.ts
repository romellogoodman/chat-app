import type { ComponentType } from "react";
import type { ZodType } from "zod";
import { chartSchema, choicesSchema, stepsSchema, variantsSchema } from "@/lib/gen-ui/schemas";
import { Chart } from "./chart";
import { Choices } from "./choices";
import { Steps } from "./steps";
import { Variants } from "./variants";

export type WidgetEntry = {
  /** How the skeleton and error line name it. */
  label: string;
  schema: ZodType;
  Component: ComponentType<{ input: never; widgetKey: string }>;
};

/** By tool name; a ```ui fence's "type" maps to show_<type>. */
export const WIDGETS: Record<string, WidgetEntry> = {
  show_variants: { label: "set of variants", schema: variantsSchema, Component: Variants },
  show_choices: { label: "question", schema: choicesSchema, Component: Choices },
  show_chart: { label: "chart", schema: chartSchema, Component: Chart },
  show_steps: { label: "checklist", schema: stepsSchema, Component: Steps },
};
