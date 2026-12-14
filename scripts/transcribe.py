# /// script
# requires-python = ">=3.11"
# dependencies = ["mlx-audio"]
# ///
"""Transcribe one audio file locally with Cohere Transcribe 2 Nano; print the text.

The one-shot path: it loads the model every run. Chat's server uses the warm transcriber
(scripts/whisper-server.py) and falls back to this when that can't start. Same model as orcc's voice
notes, so the weights are usually cached already. The model is in scripts/nano_asr.py.

Usage: uv run --script scripts/transcribe.py <audio file> [--from SECONDS] [--prompt TEXT] [--json]
--json prints what the warm transcriber answers: {"text", "segments", "duration"}.
--prompt (the words before) only tells whether the tail starts mid-sentence: Nano can't be prompted.
"""
import argparse
import json

from nano_asr import RATE, load_audio, transcribe

parser = argparse.ArgumentParser()
parser.add_argument("file")
parser.add_argument("--from", dest="start", type=float, default=0.0)
parser.add_argument("--prompt", default="")
parser.add_argument("--json", action="store_true")
args = parser.parse_args()

audio = load_audio(args.file)
start = max(0.0, args.start)
tail = audio[int(start * RATE):]
result = {"text": "", "segments": []} if len(tail) < RATE * 0.3 else transcribe(tail, start, args.prompt)

if args.json:
    print(json.dumps({**result, "duration": len(audio) / RATE}))
else:
    print(result["text"])
