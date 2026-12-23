// The sections of Settings, apart from the panel so the page can read ?settings=<section> without
// loading it. Keep this file free of imports.
export const SECTIONS = [
  { id: "model", name: "Model", group: 0 },
  { id: "prompts", name: "Prompts", group: 0 },
  { id: "replies", name: "Replies", group: 0 },
  { id: "chats", name: "Chats", group: 1 },
  { id: "appearance", name: "Appearance", group: 1 },
  { id: "agents", name: "Agent chats", group: 2 },
  { id: "shortcuts", name: "Shortcuts", group: 2 },
  { id: "updates", name: "Updates", group: 2 },
] as const satisfies readonly { id: string; name: string; group: number }[];

export type SectionId = (typeof SECTIONS)[number]["id"];

export function isSection(value: string | null): value is SectionId {
  return SECTIONS.some((s) => s.id === value);
}
