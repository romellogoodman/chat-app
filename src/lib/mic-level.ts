// The recording bars in the composer's tray (ported from orcc's src/lib/mic-level.mjs, seven bars
// instead of four): how loud the microphone is, and how tall each bar stands for it. A bar's height
// is a scale from REST (silence: short, still) to 1 (a full voice). The bars are uneven and sway a
// little while there is sound, so they read as a voice and not as one meter; silence holds still.

export const BAR_COUNT = 7;
export const REST = 0.25;
/** The bars' scales under reduced motion: uneven, and they never move. */
export const STEADY = [0.5, 0.8, 0.4, 1, 0.65, 0.45, 0.7];
/** Below this (dBFS) is room noise: level 0. */
const QUIET_DB = -52;
/** At this (dBFS) and above the level is 1: a voice close to the microphone. */
const LOUD_DB = -18;

const SHARE = [0.55, 0.8, 1, 0.75, 0.95, 0.7, 0.5];
const SWAY_MS = [900, 1200, 800, 1050, 950, 1150, 850];
const SWAY_AT = [0.2, 0.55, 0.1, 0.7, 0.35, 0.85, 0.45];
const SWAY = 0.4;

const clamp01 = (n: number) => (n > 0 ? (n < 1 ? n : 1) : 0);

/** The level, 0 to 1, of one frame of an AnalyserNode's time-domain bytes (128 is silence). */
export function levelOf(samples: ArrayLike<number>) {
  if (!samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = (samples[i] - 128) / 128;
    sum += v * v;
  }
  const rms = Math.sqrt(sum / samples.length);
  if (!(rms > 0)) return 0;
  return clamp01((20 * Math.log10(rms) - QUIET_DB) / (LOUD_DB - QUIET_DB));
}

/** The level to show next: rises at once with the voice, falls back slowly. */
export function follow(shown: number, heard: number) {
  const next = heard > shown ? shown + (heard - shown) * 0.6 : shown + (heard - shown) * 0.12;
  return next < 0.005 ? 0 : clamp01(next);
}

/** Each bar's scale (REST to 1) for a level at a time (a frame's timestamp). */
export function barHeights(level: number, ms: number) {
  const l = Number.isFinite(level) ? clamp01(level) : 0;
  return SHARE.map((share, i) => {
    const sway = 1 - SWAY * (0.5 + 0.5 * Math.sin(2 * Math.PI * (ms / SWAY_MS[i] + SWAY_AT[i])));
    return REST + (1 - REST) * clamp01(l * share * sway * 1.4);
  });
}
