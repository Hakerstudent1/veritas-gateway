#!/usr/bin/env bash
# VERITAS run kit — one-command boot for your own PC.
#   ./run.sh          → docker compose up -d (image built if missing)
#   ./run.sh native   → node/tsx directly (no docker; needs node 20+ and ffmpeg)
#   ./run.sh smoke    → run the live media smoke (t75)
#   ./run.sh smoke44  → run the v4.4 spec-sheet + voice smoke (t78)
#   ./run.sh stop     → docker compose down
set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\033[1;36m[veritas]\033[0m %s\n' "$*"; }

case "${1:-up}" in
  up)
    if ! command -v docker >/dev/null 2>&1; then
      say "docker not found — try: ./run.sh native   (needs node 20+ and ffmpeg)"
      exit 1
    fi
    # auto-generate a gateway key the first time (clients use it as Bearer)
    if [ ! -f .env ] && [ ! -f .env.local ]; then
      KEY=$(openssl rand -hex 24 2>/dev/null || head -c24 /dev/urandom | od -An -tx1 | tr -d ' \n')
      printf 'GATEWAY_KEY=%s\n' "$KEY" > .env
      say "generated GATEWAY_KEY in .env — clients use: Authorization: Bearer $KEY"
    fi
    docker compose up -d --build
    say "gateway: http://localhost:3000  (dashboard, chat /v1, images, video, voice /v1)"
    say "smoke:   curl -s localhost:3000/health | head -c 200"
    ;;
  native)
    command -v ffmpeg >/dev/null || { say "ffmpeg missing — video + audio paths need it"; exit 1; }
    command -v espeak-ng >/dev/null || { say "espeak-ng missing — voice-1 TTS needs it (apt install espeak-ng)"; exit 1; }
    command -v node >/dev/null || { say "node missing (need 20+)"; exit 1; }
    python3 -c "import vosk" 2>/dev/null || say "WARN: python vosk not installed — stt-1 lane will 502 (pip install vosk); TTS still fine" >&2
    [ -d node_modules ] || npm install --no-audit --no-fund
    [ -f .env ] || cp .env.example .env
    say "starting (native) on :3000 — Ctrl-C to stop"
    exec npx tsx src/server.ts
    ;;
  smoke)
    exec npx tsx scripts/t75-media-smoke.ts
    ;;
  smoke44)
    exec npx tsx scripts/t78-specsheet-audio.ts
    ;;
  stop)
    docker compose down
    say "stopped"
    ;;
  *)
    say "usage: ./run.sh [up|native|smoke|smoke44|stop]"
    exit 1
    ;;
esac
