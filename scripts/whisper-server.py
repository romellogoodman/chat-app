# /// script
# requires-python = ">=3.11"
# dependencies = ["mlx-audio"]
# ///
"""The warm transcriber: the model kept loaded, one JSON line per request.

Chat's server starts it when you press Dictate and stops it once it has been idle a while
(src/app/api/transcribe/transcriber.ts). It reads requests on stdin and answers on stdout,
one JSON object per line, in order:

  in:  {"id": 1, "file": "/tmp/x.webm", "from": 0, "prompt": "words said before"}
  out: {"id": 1, "text": "...", "segments": [[start, end, "text"], ...], "duration": 9.8}
       {"id": 1, "error": "..."}

Before the first request it prints {"ready": true} once the model is loaded. `from` skips the
first seconds of the audio (live words re-run only the unsettled tail); segment times are from
the start of the file. `prompt`, the words settled before the tail, only tells whether the tail
starts mid-sentence: the model (Cohere Transcribe 2 Nano, scripts/nano_asr.py) can't be prompted.
It exits when stdin closes, so it never outlives the server that owns it. Same model as scripts/transcribe.py (the one-shot fallback) and orcc's voice notes (ported from ~/code/orcc), so the weights are
usually cached already.
"""
import json
import sys

import numpy as np

# stdout carries the protocol; anything a library prints goes to stderr instead
out = sys.stdout
sys.stdout = sys.stderr

import nano_asr  # noqa: E402  (beside this script)
from nano_asr import RATE, load_audio, transcribe  # noqa: E402


def send(obj):
    out.write(json.dumps(obj) + "\n")
    out.flush()


def run(req):
    audio = load_audio(req["file"])
    duration = len(audio) / RATE
    start = max(0.0, float(req.get("from") or 0))
    tail = audio[int(start * RATE):]
    if len(tail) < RATE * 0.3:  # under a third of a second: nothing to hear yet
        return {"text": "", "segments": [], "duration": duration}
    return {**transcribe(tail, start, req.get("prompt") or ""), "duration": duration}


# load the model (and its compiled kernels) before saying ready
nano_asr.model().generate(np.zeros(RATE, dtype=np.float32), language="en")
send({"ready": True})

for line in sys.stdin:
    if not line.strip():
        continue
    req = {}
    try:
        req = json.loads(line)
        send({"id": req.get("id"), **run(req)})
    except Exception as e:  # one bad file never takes the process down
        # (ffmpeg's errors carry its whole banner; the last line says what went wrong)
        last = (str(e).strip().splitlines() or [""])[-1]
        send({"id": req.get("id"), "error": f"{type(e).__name__}: {last}"[:500]})
