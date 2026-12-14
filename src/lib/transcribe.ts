"use client";
// Where dictation's words come from: this app's server running a local transcriber
// (/api/transcribe, on your own machine), else OpenAI's /audio/transcriptions when OpenAI is the
// provider, else nowhere (the Dictate button says why).
import { authHeaders, errorText, joinUrl } from "./openai";
import type { Settings } from "./types";
import { passQuery, type Pass, type Settled } from "./whisper";

export type Dictation =
  | { backend: "server" }
  | { backend: "openai"; baseUrl: string; apiKey: string }
  | { backend: null; reason: string };

/** OpenAI's transcription model. */
export const OPENAI_TRANSCRIBE_MODEL = "gpt-4o-mini-transcribe";

let local: Promise<{ available: boolean; reason: string | null }> | undefined;
/** Whether this app's server can transcribe (asked once). */
export function localTranscriber() {
  local ??= fetch("/api/transcribe")
    .then((r) => (r.ok ? r.json() : { available: false, reason: null }))
    .catch(() => ({ available: false, reason: null }));
  return local;
}

export function pickDictation(settings: Settings, server: { available: boolean; reason: string | null } | null): Dictation {
  if (server?.available) return { backend: "server" };
  if (settings.provider === "openai") {
    if (settings.apiKey) return { backend: "openai", baseUrl: settings.baseUrl, apiKey: settings.apiKey };
    return { backend: null, reason: "Add your OpenAI API key in Settings to dictate." };
  }
  return {
    backend: null,
    reason: server?.reason
      ? `${server.reason} Or choose OpenAI as the provider.`
      : "Dictation needs Chat running on your computer (the desktop app or npm run dev), or OpenAI as the provider.",
  };
}

/** One pass of the local transcriber over a recording. */
export async function transcribeLocal(recording: Blob, settled: Settled, live: boolean): Promise<Pass> {
  const res = await fetch(`/api/transcribe${passQuery(settled, live)}`, {
    method: "POST",
    headers: { "content-type": recording.type || "audio/webm" },
    body: recording,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

/** The whole recording through OpenAI (no live passes: each would be billed). */
export async function transcribeOpenAI(recording: Blob, baseUrl: string, apiKey: string): Promise<string> {
  const ext = recording.type.includes("mp4") ? "m4a" : recording.type.includes("ogg") ? "ogg" : "webm";
  const form = new FormData();
  form.append("file", recording, `dictation.${ext}`);
  form.append("model", OPENAI_TRANSCRIBE_MODEL);
  const res = await fetch(joinUrl(baseUrl, "/audio/transcriptions"), { method: "POST", headers: authHeaders(apiKey), body: form });
  if (!res.ok) throw new Error(await errorText(res));
  const json = await res.json();
  return String(json.text ?? "").trim();
}
