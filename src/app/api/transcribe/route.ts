import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { connection } from "next/server";
import { proxyEnabled } from "@/lib/proxy";
import { BusyError, oneShot, StoppedError, unavailable, whisper } from "./transcriber";

const MAX_BYTES = 25 * 1024 * 1024;

/** Whether this server can transcribe: only where it forwards requests (your own machine). */
export async function GET() {
  await connection();
  const why = proxyEnabled() ? unavailable() : "Dictation runs on your own computer, not on the hosted site.";
  return Response.json({ available: !why, reason: why });
}

/**
 * Dictation: the page posts its recording (webm/mp4) and gets `{text, segments, duration}` back,
 * from Cohere Transcribe 2 Nano (mlx-audio) on this machine, the model orcc uses. The warm
 * transcriber answers; if it can't run, the one-shot script does. The audio is deleted as soon as
 * the pass ends. Query: `from` (seconds) transcribes only what comes after, `prompt` is the words
 * before it, and `live=1` marks a provisional pass while recording: those never take the slow
 * path, they get a 503 instead (src/lib/whisper.ts).
 */
export async function POST(req: Request) {
  if (!proxyEnabled()) return Response.json({ error: "Dictation is off on this server" }, { status: 403 });
  const why = unavailable();
  if (why) return Response.json({ error: why }, { status: 501 });
  const url = new URL(req.url);
  const live = url.searchParams.get("live") === "1";
  const from = Math.max(0, Number(url.searchParams.get("from")) || 0);
  const prompt = (url.searchParams.get("prompt") ?? "").slice(0, 500);
  const bytes = new Uint8Array(await req.arrayBuffer());
  if (!bytes.length) return Response.json({ error: "Empty recording" }, { status: 400 });
  if (bytes.length > MAX_BYTES) return Response.json({ error: "Recording too long" }, { status: 413 });

  const type = req.headers.get("content-type") ?? "";
  const ext = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : type.includes("wav") ? "wav" : "webm";
  const file = path.join(os.tmpdir(), `chat-app-voice-${crypto.randomUUID()}.${ext}`);
  await fs.writeFile(file, bytes);
  try {
    try {
      return Response.json(await whisper().transcribe({ file, from, prompt }));
    } catch (error) {
      if (error instanceof BusyError) return Response.json({ error: "Transcriber busy" }, { status: 503 });
      if (!(error instanceof StoppedError)) throw error; // the audio, not the process: the fallback would fail too
      if (live) return Response.json({ error: String(error.message).slice(0, 500) }, { status: 503 });
      console.warn(`[chat-app] warm transcriber unavailable, using the one-shot script: ${error.message}`);
    }
    return Response.json(await oneShot(file, from, prompt));
  } catch (error) {
    return Response.json({ error: String((error as Error)?.message ?? error).slice(0, 500) }, { status: 500 });
  } finally {
    await fs.rm(file, { force: true });
  }
}
