"""Dictation's transcriber, shared by scripts/whisper-server.py (warm) and scripts/transcribe.py
(one-shot): Cohere Transcribe 2 Nano through mlx-audio, run on this Mac.

`transcribe(tail, start)` answers in the shape the live rules (src/lib/whisper.ts) expect:
{"text", "segments": [[start, end, text], ...]} with times from the start of the note. Nano works
in ~35 s chunks, which are too coarse for settling, so the segments are phrases rebuilt from its
word times: a new one at each pause and sentence end, none longer than PHRASE_MAX seconds.

Nano takes no prompt (Whisper's `initial_prompt`). The `prompt` the server passes, the words
settled before this tail, is only used to tell whether the tail starts mid-sentence.
"""
import subprocess

import numpy as np

MODEL = "CohereLabs/cohere-transcribe-2.0-nano"
RATE = 16000
PHRASE_MAX = 8.0
PAUSE = 0.6
ENDS = (".", "?", "!", "。", "？", "！")
ABBREVS = {"dr.", "mr.", "mrs.", "ms.", "st.", "prof.", "vs.", "etc.", "e.g.", "i.e."}

_model = None


def model():
    global _model
    if _model is None:
        from mlx_audio.stt import load

        _model = load(MODEL)
    return _model


def load_audio(file):
    """Any file ffmpeg can read (the browser's webm, Safari's mp4) as 16 kHz mono float32."""
    out = subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-i", file, "-f", "s16le", "-ac", "1", "-ar", str(RATE), "-"],
        capture_output=True,
        check=False,
    )
    if out.returncode != 0:
        raise RuntimeError(out.stderr.decode(errors="replace"))
    return np.frombuffer(out.stdout, np.int16).astype(np.float32) / 32768.0


def phrases(words):
    groups, cur = [], []
    for w in words:
        if cur and (
            w["start"] - cur[-1]["end"] > PAUSE
            or w["end"] - cur[0]["start"] > PHRASE_MAX
            or (cur[-1]["word"].endswith(ENDS) and cur[-1]["word"].lower() not in ABBREVS)
        ):
            groups.append(cur)
            cur = []
        cur.append(w)
    if cur:
        groups.append(cur)
    return groups


def transcribe(tail, start=0.0, prompt=""):
    """`tail` is the audio from `start` seconds on; `prompt`, the words before it. Language is
    detected, as Whisper did."""
    result = model().generate(tail, language=None, transcript_mode="verbatim", word_timestamps=True)
    chunks = list(result.segments)
    words = [w for s in chunks for w in s.get("words") or []]
    if not words:  # no timings came back: fall back to Nano's own chunks
        segments = [[round(s["start"] + start, 2), round(s["end"] + start, 2), s["text"].strip()] for s in chunks]
    else:
        # Each chunk's first word comes capitalized even mid-sentence; lowercase it when the
        # chunk before didn't end a sentence and the word appears lowercase elsewhere.
        # The tail itself starts mid-sentence when the words before it didn't end one.
        vocab = {w.strip(",.;:?!") for w in prompt.split() if w[:1].islower()}
        vocab |= {w["word"].strip(",.;:?!") for w in words if w["word"][:1].islower()}
        before = [{"text": prompt or "."}] + chunks
        for prev, s in zip(before, chunks):
            first = (s.get("words") or [None])[0]
            if first and not prev["text"].rstrip().endswith(ENDS) and first["word"][:1].isupper() \
                    and first["word"].lower().strip(",.;:?!") in vocab:
                first["word"] = first["word"][0].lower() + first["word"][1:]
        segments = [
            [round(g[0]["start"] + start, 2), round(g[-1]["end"] + start, 2), " ".join(w["word"] for w in g)]
            for g in phrases(words)
        ]
    return {"text": " ".join(s[2] for s in segments).strip(), "segments": segments}
