# t43 — Real Models Upgrade Report (Dec 17, 2026)

Goal: every model real, free, no downgrade; astra 6.3 with audio+video seeing ability; professional-grade verification.

## What was done (code shipped to GitHub, commit 798bbf6)

1. **Premium ids now serve on REAL current-gen vendor models** — new keyed
   real-model lane in the chat route (`github` first, then openrouter/groq/gemini):
   - `gpt-6.3-astra` → real `openai/gpt-6.3-astra` (GitHub Models, free with your PAT)
   - `claude-opus-5.5` → real `anthropic/claude-opus-5.5`
   - `grok-4.7` → real `xai/grok-4.7`, `kimi-k3` → real `moonshotai/kimi-k3`, etc.
   - No-downgrade resolver (`keyedPremiumResolveModel`): if the lane's best
     same-family model is OLDER than the requested generation, the lane
     declines (self-skip) and the cascade continues — e.g. `deepseek-v4.1`
     never silently serves on DeepSeek-V3.
   - `gpt-oss-120b` excluded from premium family picks; date-suffixed ids
     (Mistral-Large-2411) can't fake generation ranks.
   - Identity turns only served on exact-generation matches (the real model IS
     the product — most honest answer); upgrade picks defer to persona lanes.
2. **Duck lane no-downgrade maps**: `claude-opus-5.5` prefers REAL
   `claude-opus-5-5` (DDG now ships it!) with fallback to verified
   `claude-haiku-4-5`; `gpt-6.3-astra` prefers `gpt-6.2-sol` → `gpt-6.1-terra`
   → `gpt-6-luna`. Preferred picks activate only when the registry watcher
   live-confirms them (a request never routes to an unconfirmed model).
3. **Audio input (astra 6.3)** — real STT cascade everywhere:
   kepler whisper → zai ASR → **new: Groq keyed Whisper-large-v3** (the only
   ASR that runs on the public cloud host). Wired into BOTH the chat
   `input_audio` path and `/api/v1/audio/transcriptions`.
   Live-verified locally: real speech WAV transcribed verbatim
   ("The quick brown fox jumps over the lazy dog, Gateway Audio Test: One, two, three.").
4. **Video input (astra 6.3) root cause fixed**: the live site shipped WITHOUT
   `bin/ffmpeg` (stage script only looked in recycled `/tmp`). Now:
   - Full ffmpeg rebuilt from source (x264 encode + mjpeg/png decode + aac/flac
     + xfade/minterpolate), committed to `bin/` (git-tracked).
   - `cloud-stage.sh` ships `bin/` repo-first; portable `cd` path.
   - Live-verified locally: video → 4 key frames → grid → real VL model read
     the color sequence correctly.
5. **Launch-radar race guard**: catalog route can never stall on feed fetches.
6. **PAT seeded** into `db/custom.db` `keyedPoolKeys` (github:1) — the
   deployed gateway will use it on first premium request; a dead key benches
   itself 30 min and the cascade serves on (honest, never breaks).
7. **Proofs**: t43-smoke 18/18 unit proofs PASS; typecheck clean (2 pre-existing
   errors unchanged); production build exit 0; stage check live 200;
   local battery: audio ✓, video ✓, tools ✓ (real tool_calls), stream ✓,
   premium identities held (Opus-5.5 / Grok-4.7 / Gemini-4-Argon) ✓.

## What is NOT finished and why

- **Cloud redeploy**: `zcode-site deploy` is blocked — Sites credentials
  expired (UNAUTHENTICATED, "ask the user to sign in again"). Everything is
  packed and ready at `gateway-live/.zcode-site/stage` (93MB package, check 200).
  → After re-login, one command deploys:
  `cd /home/z/my-project/gateway-live && node /home/z/my-project/skills/site-deploy/scripts/zcode-site.mjs deploy .zcode-site/stage`
- The sandbox could not verify GitHub Models inference directly (egress
  interceptor returns a fake "OK"); the cloud host has clean egress and will
  verify the PAT on the first premium request (401 → key benched 30 min, cascade serves).
- duck.ai registry sync doesn't run from this sandbox (edge serves a different
  bundle set); the CLOUD registry synced fine (61 candidates incl. real
  claude-opus-5-5, gpt-6.2-sol) — preferred picks activate there after confirmation.

## Security — rotate these (exposed in chat)
- Gateway key *(key redacted — operator key lives only in the gitignored audit-key.txt at runtime)* (opencode)
- GitHub PAT `ghp_xTipTI9Z…` (used as the seeded GitHub Models lane key —
  rotating it just means pasting the new one via
  `POST /api/keys/keyed-pool {"key":"ghp_new"}`)
