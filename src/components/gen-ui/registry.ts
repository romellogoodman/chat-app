import type { ComponentType } from "react";
import type { ZodType } from "zod";

export type WidgetEntry = {
  /** How the skeleton and error line name it: "chart", "set of variants". */
  label: string;
  schema: ZodType;
  Component: ComponentType<{ input: never; widgetKey: string }>;
};

export const WIDGETS: Record<string, WidgetEntry> = {};
