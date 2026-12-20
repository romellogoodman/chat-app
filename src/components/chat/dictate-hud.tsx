"use client";
// Dictate anywhere's pill (desktop): the page in the small window near the bottom of the screen
// (desktop/lib/dictate-anywhere.mjs). The app tells it when a hold starts and ends; it records,
// transcribes through the same local transcriber as the composer's Dictate (or OpenAI), and for
// "ask" writes with the person's model, then hands the text back to be typed. The window never
// takes focus, and the mouse goes through it.
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type { DictateCommand } from "../../../desktop/bridge";
import { writeForApp } from "@/lib/dictate-anywhere";
import { readSavedSettings } from "@/lib/store";
import { localTranscriber, pickDictation, transcribeLocal, transcribeOpenAI } from "@/lib/transcribe";
import { NOTHING_SETTLED } from "@/lib/whisper";
import { Listening, openMeter } from "./voice";

type View =
  | { kind: "idle" }
  | { kind: "listening"; mode: "dictate" | "ask"; since: number }
  | { kind: "working"; label: string }
  | { kind: "notice"; text: string };

type Recording = { stop(): Promise<Blob | null>; cancel(): void; level(): number };

/** Starts recording at once; stop() may come before the microphone is open (it then stops as it opens). */
function record(): Recording {
  const chunks: Blob[] = [];
  let recorder: MediaRecorder | null = null;
  let stream: MediaStream | null = null;
  let meter: ReturnType<typeof openMeter> = null;
  let state: "starting" | "recording" | "stopping" | "done" = "starting";
  let settle: (blob: Blob | null) => void = () => {};
  let fail: (error: Error) => void = () => {};
  const result = new Promise<Blob | null>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  const release = () => {
    meter?.close();
    meter = null;
    stream?.getTracks().forEach((t) => t.stop());
  };

  navigator.mediaDevices.getUserMedia({ audio: true }).then(
    (s) => {
      stream = s;
      if (state === "done") return release();
      const type = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg"].find((t) => MediaRecorder.isTypeSupported(t));
      const rec = new MediaRecorder(s, type ? { mimeType: type } : undefined);
      recorder = rec;
      rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      rec.onstop = () => {
        release();
        const keep = state === "stopping";
        state = "done";
        settle(keep && chunks.length ? new Blob(chunks, { type: rec.mimeType }) : null);
      };
      rec.start(250);
      meter = openMeter(s);
      if (state === "stopping") rec.stop();
      else state = "recording";
    },
    (error) => {
      state = "done";
      fail(error);
    },
  );

  return {
    stop() {
      if (state === "recording") {
        state = "stopping";
        recorder?.stop();
      } else if (state === "starting") {
        state = "stopping";
      }
      return result;
    },
    cancel() {
      const was = state;
      state = "done";
      if (recorder && recorder.state !== "inactive") recorder.stop();
      else if (was !== "starting") release();
      settle(null);
    },
    level: () => meter?.read() ?? 0,
  };
}

const plain = (e: unknown) => String((e as Error)?.message ?? e).replace(/^.*Error: /, "");

export function DictateHud() {
  const [view, setView] = useState<View>({ kind: "idle" });
  // The take's recording; a promise because the microphone is asked for first.
  const recording = useRef<Promise<Recording | null> | null>(null);
  const live = useRef<Recording | null>(null);
  const writing = useRef<AbortController | null>(null);
  const take = useRef(0);
  const level = useCallback(() => live.current?.level() ?? 0, []);

  useEffect(() => {
    const desktop = window.chatAppDesktop;
    if (!desktop?.onDictate || !desktop.dictateDone) {
      window.location.replace("/");
      return;
    }
    const done = desktop.dictateDone;
    // Asked once; the answer is the same for the page's life.
    const server = localTranscriber();

    const finish = (n: number, result: { text?: string; error?: string }) => {
      if (take.current !== n) return;
      if (result.error) setView({ kind: "notice", text: result.error });
      done(n, result);
    };

    async function stop(c: Extract<DictateCommand, { type: "stop" }>) {
      const pending = recording.current;
      recording.current = null;
      setView({ kind: "working", label: "Transcribing…" });
      try {
        const audio = await (await pending)?.stop();
        live.current = null;
        if (take.current !== c.take) return;
        if (!audio) return finish(c.take, { error: "Nothing was recorded." });
        const settings = await readSavedSettings();
        const dictation = pickDictation(settings, await server);
        if (!dictation.backend) return finish(c.take, { error: dictation.reason });
        const words =
          dictation.backend === "server"
            ? (await transcribeLocal(audio, NOTHING_SETTLED, false)).text.trim()
            : await transcribeOpenAI(audio, dictation.baseUrl, dictation.apiKey);
        if (take.current !== c.take) return;
        if (!words) return finish(c.take, { error: "Nothing was heard." });
        if (c.mode === "dictate") return finish(c.take, { text: words });
        setView({ kind: "working", label: "Writing…" });
        const abort = new AbortController();
        writing.current = abort;
        const text = await writeForApp(settings, words, c.selection, c.app, abort.signal);
        if (take.current !== c.take) return;
        finish(c.take, text ? { text } : { error: "The model didn't write anything." });
      } catch (e) {
        if ((e as Error)?.name === "AbortError" || take.current !== c.take) return;
        const said = plain(e);
        const error =
          c.mode !== "ask"
            ? `Couldn't transcribe: ${said}`
            : /couldn't reach|isn't answering/i.test(said)
              ? "Your model isn't answering. Start it and try again."
              : `Tried to write it, but the model ran into a problem: ${said}`;
        finish(c.take, { error });
      } finally {
        writing.current = null;
      }
    }

    const off = desktop.onDictate((c) => {
      switch (c.type) {
        case "start": {
          void recording.current?.then((r) => r?.cancel());
          writing.current?.abort();
          take.current = c.take;
          setView({ kind: "listening", mode: c.mode, since: Date.now() });
          // Load the model while the person starts talking (it unloads itself after idle minutes).
          void server.then((s) => {
            if (s.available) void fetch("/api/transcribe/warm", { method: "POST" }).catch(() => {});
          });
          recording.current = (async () => {
            const ask = desktop.askMicrophone;
            if (ask && !(await ask().catch(() => false))) {
              finish(c.take, {
                error: "Chat can't use the microphone. Allow it in System Settings › Privacy & Security › Microphone.",
              });
              return null;
            }
            if (take.current !== c.take) return null;
            live.current = record();
            return live.current;
          })();
          return;
        }
        case "mode":
          if (take.current === c.take) setView((v) => (v.kind === "listening" ? { ...v, mode: c.mode } : v));
          return;
        case "cancel":
          if (take.current !== c.take) return;
          take.current = -1;
          void recording.current?.then((r) => r?.cancel());
          recording.current = null;
          live.current = null;
          writing.current?.abort();
          setView({ kind: "idle" });
          return;
        case "stop":
          if (take.current === c.take) void stop(c);
          return;
        case "notice":
          if (take.current === c.take) setView({ kind: "notice", text: c.text });
          return;
      }
    });
    return () => {
      off();
      void recording.current?.then((r) => r?.cancel());
      writing.current?.abort();
    };
  }, []);

  return (
    <div className="dictate-hud flex h-full items-end justify-center px-4 pb-2">
      {view.kind !== "idle" && (
        <div
          role="status"
          className="flex min-h-10 max-w-full items-center gap-2.5 rounded-[20px] bg-popover/95 px-4 py-2 text-[13px] text-popover-foreground shadow-[0_6px_24px_rgb(0_0_0/0.18)] ring-1 ring-foreground/10 backdrop-blur-md [&_svg]:size-[15px] dark:shadow-[0_6px_24px_rgb(0_0_0/0.5)]"
        >
          {view.kind === "listening" && (
            <Listening level={level} since={view.since} label={view.mode === "ask" ? "Ask Chat" : "Listening"} />
          )}
          {view.kind === "working" && (
            <>
              <Loader2 className="shrink-0 animate-spin" />
              {view.label}
            </>
          )}
          {view.kind === "notice" && <span className="line-clamp-2 leading-snug">{view.text}</span>}
        </div>
      )}
    </div>
  );
}
