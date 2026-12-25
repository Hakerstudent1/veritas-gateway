#!/usr/bin/env python3
"""vosk-stt.py — one-shot STT child used by src/audio.ts (gateway v4.4).

Reads 16k mono WAV bytes on stdin, prints ONE JSON line on stdout:
  {"text": "...", "words": [{"word","start","end","conf"}, ...]}
or {"error": "..."} on failure. Runs under python3 -I (isolated: no cwd
imports, no user site-packages tricks) — the vosk pip package is installed
in the interpreter's site-packages. Exits non-zero on error so the Node
parent can surface an honest 502 instead of guessing.
"""
import json
import sys
import wave

try:
    from vosk import Model, KaldiRecognizer
except ImportError:
    print(json.dumps({"error": "python vosk package not installed (pip install vosk)"}))
    sys.exit(3)


def main() -> int:
    if len(sys.argv) < 2:
        print(json.dumps({"error": "usage: vosk-stt.py <model-dir>"}))
        return 2
    model_dir = sys.argv[1]
    raw = sys.stdin.buffer.read()
    if len(raw) < 44:
        print(json.dumps({"error": "no/short audio on stdin"}))
        return 2
    try:
        wf = wave.open(__import__("io").BytesIO(raw), "rb")
    except Exception as e:  # noqa: BLE001 - reported to the parent verbatim
        print(json.dumps({"error": f"not a WAV stream: {e}"}))
        return 2

    try:
        model = Model(model_dir)
    except Exception as e:  # noqa: BLE001
        print(json.dumps({"error": f"vosk model load failed ({model_dir}): {e}"}))
        return 3

    rec = KaldiRecognizer(model, wf.getframerate())
    rec.SetWords(True)
    while True:
        data = wf.readframes(4000)
        if len(data) == 0:
            break
        rec.AcceptWaveform(data)
    result = json.loads(rec.FinalResult() or "{}")
    words = [
        {"word": w.get("word"), "start": w.get("start"), "end": w.get("end"), "conf": w.get("conf")}
        for w in (result.get("words") or [])
    ]
    print(json.dumps({"text": result.get("text", ""), "words": words}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
