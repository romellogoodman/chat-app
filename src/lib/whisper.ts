// Dictation's rules (ported from orcc's src/lib/whisper.mjs), shared by the browser
// (components/chat/use-voice.ts) and the server's warm transcriber (app/api/transcribe/).
//
// While the user talks, the recorder hands over a slice of audio every LIVE_SLICE_MS, and every
// LIVE_EVERY_MS (when the last pass is back) the audio so far goes to /api/transcribe again. Its
// words show provisional in the message box. A long take doesn't re-run from the start each time:
// once the unsettled tail passes TAIL_MAX seconds, the segments that end TAIL_KEEP seconds before
// the end are settled (their words are kept as they are) and later passes start where they stop.
// On Done, one last pass over the tail gives the final words: the settled words plus that tail.

/** How long the warm transcriber stays loaded (~0.9 GB) after its last request. */
export const IDLE_MS = 3 * 60 * 1000;
/** How often the recorder hands over audio while recording (MediaRecorder's timeslice). */
export const LIVE_SLICE_MS = 500;
/** The least time between two live passes. */
export const LIVE_EVERY_MS = 1200;
/** Seconds of unsettled audio a live pass may re-run before some of it settles. */
export const TAIL_MAX = 24;
/** Seconds at the end that never settle: the last words may still change. */
export const TAIL_KEEP = 6;
/** Requests the warm transcriber holds at once (one running, the rest waiting); more are refused. */
export const MAX_PENDING = 3;

/** The idle stop in ms: `CHAT_APP_WHISPER_IDLE_MS` when it is a positive number, else IDLE_MS. */
export function idleMs(value: string | undefined) {
  const n = Number(value);
  return value && Number.isFinite(n) && n > 0 ? n : IDLE_MS;
}

/** Whether to send a live pass now: none in flight, unheard audio, and LIVE_EVERY_MS since the last. */
export function liveDue(s: { busy: boolean; now: number; lastSent: number; chunks: number; sentChunks: number }) {
  return !s.busy && s.chunks > s.sentChunks && s.now - s.lastSent >= LIVE_EVERY_MS;
}

/** Words joined by single spaces, the empty ones left out. */
export function joinWords(...parts: (string | undefined)[]) {
  return parts
    .map((p) => (p ?? "").trim())
    .filter(Boolean)
    .join(" ");
}

/** The words kept so far, and the second they end at. */
export type Settled = { text: string; at: number };
/** Start and end in seconds from the start of the take, and its words. */
export type Segment = [number, number, string];
/** What /api/transcribe answers. */
export type Pass = { text: string; segments?: Segment[]; duration?: number };

export const NOTHING_SETTLED: Settled = { text: "", at: 0 };

/** After a live pass over the tail, the words that settle (see the header). */
export function settle(settled: Settled, pass: Pass): Settled {
  const segments = pass.segments ?? [];
  const duration = pass.duration ?? 0;
  if (duration - settled.at <= TAIL_MAX || segments.length < 2) return settled;
  let keep = segments.filter(([, end]) => end <= duration - TAIL_KEEP);
  if (!keep.length && duration - settled.at > 2 * TAIL_MAX) keep = segments.slice(0, -1);
  if (!keep.length) return settled;
  return { text: joinWords(settled.text, ...keep.map((s) => s[2])), at: keep[keep.length - 1][1] };
}

/** The words to show: the settled ones, then the tail's. */
export function liveWords(settled: Settled, tail: string | undefined) {
  return joinWords(settled.text, tail);
}

/** What the tail's pass is told was said before it: the settled words' last 200 or so characters. */
export function promptFor(settled: Settled) {
  const text = settled.text.trim();
  if (text.length <= 200) return text;
  const cut = text.slice(-200);
  const space = cut.indexOf(" ");
  return space < 0 ? cut : cut.slice(space + 1);
}

/** The query for a pass: `from` the settled point, the prompt, and `live` for a provisional pass. */
export function passQuery(settled: Settled, live: boolean) {
  const q = new URLSearchParams();
  if (settled.at > 0) q.set("from", String(settled.at));
  const prompt = promptFor(settled);
  if (prompt) q.set("prompt", prompt);
  if (live) q.set("live", "1");
  const s = q.toString();
  return s ? `?${s}` : "";
}
