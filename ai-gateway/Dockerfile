# VERITAS gateway — run image (v4.4).
# Node 24 slim + ffmpeg (video composition + audio encode) + espeak-ng (TTS)
# + python3/vosk (STT child process; 68 MB model bundled) + tsx (TS runtime).
# Media/audio files land in the container's /tmp (ephemeral by design); the
# sqlite lane-score DB is a mounted volume so learning persists.
FROM node:24-slim

# system deps: ffmpeg (motion-1 video + audio normalize/encode), espeak-ng
# (voice-1 TTS), python3 + pip (vosk STT child). Keep slim: no docs.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg espeak-ng python3 python3-pip ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# vosk Python package for the STT child (scripts/vosk-stt.py runs under -I)
RUN pip3 install --break-system-packages --no-cache-dir vosk || true

WORKDIR /app

# deps first (cached layer)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund || npm install --omit=dev --no-audit --no-fund

# NOTE: tsx is a devDependency but IS the runtime (npm start = tsx src/server.ts).
# If npm ci --omit=dev dropped it, install it explicitly.
RUN npx tsx --version >/dev/null 2>&1 || npm i -g tsx

COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
COPY opencode.json ./
# bundled vosk model (68 MB) — offline STT with zero downloads at runtime
COPY models ./models

ENV PORT=3000
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["npx", "tsx", "src/server.ts"]
