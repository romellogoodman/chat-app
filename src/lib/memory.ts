// What the person wrote about themselves in Settings, for models to read in every chat. Only the
// person writes it. It goes after the system prompt and before the project's instructions, so it is
// part of the steady start of each request; incognito chats don't get it. With none written,
// requests are exactly as they would be without the feature.
import type { Settings } from "./types";

/** About 500 tokens: a small context window keeps most of its room. */
export const MEMORY_MAX_CHARS = 2000;

/** The system message's text; "" when there's nothing written. */
export function memoryBlock(settings: Pick<Settings, "memory">) {
  const text = (settings.memory ?? "").trim().slice(0, MEMORY_MAX_CHARS).trim();
  return text && `What the person you're talking with wrote about themselves:\n\n${text}`;
}

/** The settings a chat is sent with: an incognito chat's carry no memory. Everything that counts or
 *  builds its requests reads these, so the count and the request agree. */
export function settingsForChat(settings: Settings, incognito: boolean | undefined): Settings {
  return incognito && settings.memory ? { ...settings, memory: undefined } : settings;
}

/** The messages every send starts with: the system prompt, then the memory. */
export function openingMessages(settings: Pick<Settings, "systemPrompt" | "memory">) {
  return [settings.systemPrompt.trim(), memoryBlock(settings)]
    .filter(Boolean)
    .map((content) => ({ role: "system", content }));
}
