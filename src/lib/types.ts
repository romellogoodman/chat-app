export type Role = "system" | "user" | "assistant";

export type Message = {
  id: string;
  role: Role;
  content: string;
  /** Set on assistant messages that ended in an error. */
  error?: string;
  /** Thinking text some models stream separately (reasoning_content). */
  reasoning?: string;
  /** How long the model thought, from its first reasoning token to its answer (or its last
   *  reasoning token). Missing on messages saved before this was recorded. */
  reasoningMs?: number;
  model?: string;
  createdAt: number;
};

export type Chat = {
  id: string;
  title: string;
  messages: Message[];
  createdAt: number;
  updatedAt: number;
};

/** "server": requests go through this app's /api routes (no CORS needed; desktop and local runs).
 *  "browser": the page calls the model server directly (the hosted site, which can't reach your machine). */
export type Connection = "auto" | "server" | "browser";

export type Settings = {
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  connection: Connection;
};

export const PRESETS = [
  { name: "Ollama", baseUrl: "http://localhost:11434/v1" },
  { name: "LM Studio", baseUrl: "http://localhost:1234/v1" },
  { name: "llama.cpp", baseUrl: "http://localhost:8080/v1" },
  { name: "OpenAI", baseUrl: "https://api.openai.com/v1" },
] as const;

export const DEFAULT_SETTINGS: Settings = {
  baseUrl: "http://localhost:11434/v1",
  apiKey: "",
  model: "",
  systemPrompt: "",
  connection: "auto",
};
