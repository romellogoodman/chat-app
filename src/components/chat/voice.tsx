"use client";
// Dictation in the composer (ported from orcc's composer/use-voice.ts and mic-bars.tsx). Dictate
// records with MediaRecorder; while recording, the audio so far is re-transcribed every ~1.2 s and
// its words show muted in the draft (local transcriber only). Done runs a last pass and puts the
// words in the draft as ordinary text; Esc or × throws the take away. It never sends by itself.
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Mic, X } from "lucide-react";
import type {} from "../../../desktop/bridge";
import { barHeights, BAR_COUNT, follow, levelOf, REST, STEADY } from "@/lib/mic-level";
import { transcribeLocal, transcribeOpenAI, type Dictation } from "@/lib/transcribe";
import { liveDue, liveWords, LIVE_SLICE_MS, NOTHING_SETTLED, settle } from "@/lib/whisper";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { trayButton } from "./tray";

type Meter = { read: () => number; close: () => void };

/** A level meter on the recorder's stream; null without Web Audio (the bars then rest). */
function openMeter(stream: MediaStream): Meter | null {
  try {
    const context = new AudioContext();
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 256;
    source.connect(analyser); // not on to the speakers: nothing plays back
    void context.resume().catch(() => {});
    const samples = new Uint8Array(analyser.fftSize);
    return {
      read() {
        analyser.getByteTimeDomainData(samples);
        return levelOf(samples);
      },
      close() {
        source.disconnect();
        void context.close().catch(() => {});
      },
    };
  } catch {
    return null;
  }
}

export type VoiceState = "idle" | "recording" | "transcribing";

export function useVoice(dictation: Dictation, onText: (text: string) => void, onError: (message: string) => void) {
  const [state, setState] = useState<VoiceState>("idle");
  const [live, setLive] = useState("");
  const [since, setSince] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const meter = useRef<Meter | null>(null);
  // `take` tells a late answer from an older (or discarded) take.
  const pass = useRef({ take: 0, settled: NOTHING_SETTLED, busy: false, lastSent: 0, sentChunks: 0, keep: true });
  const cb = useRef({ onText, onError, dictation });
  useEffect(() => {
    cb.current = { onText, onError, dictation };
  });

  const release = useCallback(() => {
    meter.current?.close();
    meter.current = null;
    const rec = recorder.current;
    recorder.current = null;
    if (rec && rec.state !== "inactive") {
      rec.ondataavailable = null;
      rec.onstop = null;
      rec.stop();
    }
    rec?.stream.getTracks().forEach((t) => t.stop());
  }, []);

  // Leaving mid-recording drops the take and frees the microphone.
  useEffect(
    () => () => {
      pass.current.take++;
      release();
    },
    [release],
  );

  function livePass(soFar: Blob, chunks: number) {
    const p = pass.current;
    const now = Date.now();
    if (!liveDue({ busy: p.busy, now, lastSent: p.lastSent, chunks, sentChunks: p.sentChunks })) return;
    const { take, settled } = p;
    Object.assign(p, { busy: true, lastSent: now, sentChunks: chunks });
    transcribeLocal(soFar, settled, true)
      .then((result) => {
        if (pass.current.take !== take) return;
        setLive(liveWords(settled, result.text));
        pass.current.settled = settle(settled, result);
      })
      // A live pass that fails (busy, still loading) is skipped: the next one or Done catches up.
      .catch(() => {})
      .finally(() => {
        if (pass.current.take === take) pass.current.busy = false;
      });
  }

  async function start() {
    const { dictation } = cb.current;
    if (!dictation.backend || state !== "idle") return;
    const ask = window.chatAppDesktop?.askMicrophone;
    if (ask && !(await ask().catch(() => false))) {
      cb.current.onError("Chat can't use the microphone. Allow it in System Settings › Privacy & Security › Microphone.");
      return;
    }
    // Load the model while the user starts talking (it stops itself after a few idle minutes).
    if (dictation.backend === "server") void fetch("/api/transcribe/warm", { method: "POST" }).catch(() => {});
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg"].find((t) => MediaRecorder.isTypeSupported(t));
      const rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      const take = pass.current.take + 1;
      pass.current = { take, settled: NOTHING_SETTLED, busy: false, lastSent: Date.now(), sentChunks: 0, keep: true };
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => {
        if (!e.data.size) return;
        chunks.push(e.data);
        if (rec.state === "recording" && dictation.backend === "server")
          livePass(new Blob(chunks, { type: rec.mimeType }), chunks.length);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        meter.current?.close();
        meter.current = null;
        recorder.current = null;
        const p = pass.current;
        if (p.take !== take || !p.keep) return;
        p.take++; // live answers still on the way are dropped
        const recording = new Blob(chunks, { type: rec.mimeType });
        const settled = p.settled;
        setState("transcribing");
        const final =
          dictation.backend === "openai"
            ? transcribeOpenAI(recording, dictation.baseUrl, dictation.apiKey)
            : transcribeLocal(recording, settled, false).then((r) => liveWords(settled, r.text));
        final
          .then((text) => {
            if (text) cb.current.onText(text);
            else cb.current.onError("Nothing was heard.");
          })
          .catch((e) => cb.current.onError(`Couldn't transcribe: ${(e as Error).message}`))
          .finally(() => {
            setLive("");
            setState("idle");
          });
      };
      recorder.current = rec;
      setLive("");
      rec.start(LIVE_SLICE_MS);
      meter.current = openMeter(stream);
      setSince(Date.now());
      setState("recording");
    } catch (e) {
      release();
      cb.current.onError(`Microphone unavailable: ${(e as Error).message}`);
    }
  }

  /** Done: keep the words. */
  function finish() {
    const rec = recorder.current;
    if (rec && rec.state !== "inactive") rec.stop();
  }

  /** Esc or ×: throw the take away. */
  function discard() {
    pass.current.keep = false;
    pass.current.take++;
    release();
    setLive("");
    setState("idle");
  }

  /** How loud the microphone is now, 0 to 1. Read it per frame, not in render. */
  const level = useCallback(() => meter.current?.read() ?? 0, []);

  const supported = typeof window !== "undefined" && !!window.MediaRecorder && !!navigator.mediaDevices?.getUserMedia;
  return { supported, state, live, since, level, start, finish, discard };
}

const BARS = Array.from({ length: BAR_COUNT }, (_, i) => i);

/**
 * The red bars and the time while recording. Each frame writes the bars' scale and the time
 * straight to the DOM, so nothing re-renders while you talk. Reduced motion holds them still.
 */
function Listening({ level, since }: { level: () => number; since: number }) {
  const bars = useRef<HTMLSpanElement>(null);
  const time = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const els = Array.from(bars.current?.children ?? []) as HTMLElement[];
    const draw = (h: number[]) => els.forEach((el, i) => (el.style.transform = `scaleY(${h[i]})`));
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (still) draw(STEADY);
    let shown = 0;
    let secs = -1;
    let frame = requestAnimationFrame(function tick(ms) {
      if (!still) {
        shown = follow(shown, level());
        draw(barHeights(shown, ms));
      }
      const s = Math.floor((Date.now() - since) / 1000);
      if (s !== secs && time.current) {
        secs = s;
        time.current.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
      }
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [level, since]);

  return (
    <>
      <span ref={bars} aria-hidden className="inline-flex h-4 items-center gap-0.5 text-destructive">
        {BARS.map((i) => (
          <i key={i} className="block h-[15px] w-[3px] rounded-[2px] bg-current" style={{ transform: `scaleY(${REST})` }} />
        ))}
      </span>
      <span className="text-foreground">Listening</span>
      <span ref={time} className="tabular-nums">
        0:00
      </span>
    </>
  );
}

/** The tray's right side: Dictate, or the recording state (bars, Listening, time, Done, ×). */
export function DictateControls({
  voice,
  dictation,
}: {
  voice: ReturnType<typeof useVoice>;
  dictation: Dictation;
}) {
  // Esc throws the take away.
  const { state, discard } = voice;
  useEffect(() => {
    if (state !== "recording") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        discard();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state, discard]);

  if (state === "recording")
    return (
      <span role="status" className="flex items-center gap-2.5 pl-1">
        <Listening level={voice.level} since={voice.since} />
        <span className="flex items-center gap-1">
          <button
            type="button"
            onClick={voice.finish}
            className="h-[30px] rounded-full bg-background px-3 text-[13px] font-medium text-foreground shadow-[0_0_0_1px_var(--border)] outline-none hover:bg-background/70 focus-visible:ring-2 focus-visible:ring-ring/50 dark:bg-card"
          >
            Done
          </button>
          <button
            type="button"
            onClick={voice.discard}
            aria-label="Discard recording"
            title="Discard (Esc)"
            className="grid size-[30px] place-items-center rounded-full text-muted-foreground outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 [&_svg]:size-4"
          >
            <X />
          </button>
        </span>
      </span>
    );
  if (state === "transcribing")
    return (
      <span role="status" className="flex h-[30px] items-center gap-1.5 px-2.5 [&_svg]:size-[15px]">
        <Loader2 className="animate-spin" />
        Transcribing…
      </span>
    );

  const why = !voice.supported ? "This browser can't record audio." : dictation.backend ? null : dictation.reason;
  const button = (
    <button type="button" disabled={!!why} onClick={() => void voice.start()} className={trayButton}>
      <Mic />
      Dictate
    </button>
  );
  if (!why) return button;
  // A disabled button gets no pointer events, so the tooltip hangs on a wrapper.
  return (
    <Tooltip>
      <TooltipTrigger render={<span tabIndex={0} className="rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/50" />}>
        {button}
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{why}</TooltipContent>
    </Tooltip>
  );
}
