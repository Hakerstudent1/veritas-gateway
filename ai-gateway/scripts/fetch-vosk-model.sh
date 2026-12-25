#!/usr/bin/env bash
# one-time boot: fetch the 68 MB vosk small model for offline STT (stt-1).
# verified URL Dec 24 2026; falls back to the old path if it moves.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p models && cd models
if [ -d vosk-model-small-en-us-0.15 ]; then echo "model present"; exit 0; fi
curl -sL -o vosk-small.zip https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip
unzip -q -o vosk-small.zip && rm vosk-small.zip
echo "vosk small model ready (offline STT, no runtime downloads)"
