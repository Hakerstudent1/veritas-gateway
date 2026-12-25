# Free tiers — what is actually free, verified Dec 2026

> **No signups needed for the default boot.** The keyless lanes (Pollinations
> text + image) answer immediately. Everything below only *widens the pool*.

| Provider | Get the key | Free limit (as measured/verified) | Notes |
|---|---|---|---|
| **Pollinations** (default, keyless) | — | keyless text (`openai-fast`, tier "anonymous") + keyless image (`sana`); text tier cadence-meters bursts (~45s park windows); image ~0.3s each, bursts can 402 | The always-on floor. Token removes cadence. |
| **Groq** | console.groq.com | Generous free daily quota (thousands of requests/day class), fast Llama 70B, true tool calling | Highest leverage key you can add. |
| **GitHub Models** | github.com → Settings → Developer settings → PAT (no scopes needed) | Free with a GitHub account; per-model daily request caps (tens to low hundreds) | GPT-class models free. |
| **Google AI Studio** | aistudio.google.com | Free tier with per-model RPM/EPD caps | Long context. |
| **OpenRouter** | openrouter.ai | `:free` model tier, per-model daily caps | One key, many free models. |

**Verify before you trust:** provider limits change. The gateway probes every
key at boot (strongest model first) — a dead or capped key simply doesn't
become a lane, and re-probes every 10 minutes until it heals.

## The honest ceiling (read this once)

There is **no free hosted frontier text-to-video API** (Sora/Veo/Wan cloud —
all paid). What the gateway does about it:

- `motion-1` (default): real, free, keyless — LLM storyboard → generated
  keyframes → ffmpeg ken-burns composition. Real mp4 output, honest label.
- `LOCAL_VIDEO_URL` (optional): point at your own open-weights video server
  (ComfyUI + Wan 2.x / LTX-Video on a GPU you own) → then `wan-2.2`-style
  model names route there. That is the only real "free frontier video" —
  your own GPU, open weights. *(Unverified adapter: expects video bytes or
  `{url\|video_b64}` JSON; POST shape `{prompt,seconds,width,height,fps}`.)*
- Anything else claiming free frontier video: it is lying, and this gateway
  will answer 501 instead of pretending.

## Voice: fully free and local (v4.4 — no key, no upload, no cost)

| Capability | Model id | Engine (all local binaries) | Measured live |
|---|---|---|---|
| SPEAK (TTS) | `voice-1` | espeak-ng + ffmpeg mp3 | 14 KB mp3 in 90 ms; 6 voices; robotic timbre, labeled honestly |
| LISTEN (STT) | `stt-1` | vosk-small (68 MB model bundled, offline Kaldi) | voice-1 output round-trips EXACTLY (the quick brown fox → same text back, 1.9 s) |

No free cloud TTS/STT is trusted here: the local stack needs no key and
never uploads your audio. Limits stated plainly: TTS is formant-class
(robotic), STT is English-only, clear-speech-grade — below Whisper-large on
noise. Every model also has a full spec sheet at `/v1/models/<id>`:
modalities (text / see / watch / listen / speak), context window, measured
tok/s, benchmarks tagged measured/inferred/static, and the matched
real-world model class (see the verdict below).

## The verdict on the chat names (measured by t77/t78, not guessed)

`gpt-6.3-astra`, `gpt-5.6-luna`, `claude-opus-5.5`, `gemini-4-argon`,
`deepseek-v4-pro` are **aliases over one measured engine: GLM-4-class**
(identity self-report "GLM-4, Zhipu AI"; 2.5 tok/s anonymous ceiling;
bat-and-ball PASS; AR-vs-diffusion PASS). `auto` adds the VERITAS layer
(XV verification + consensus): measured 6/6 vs raw 5/6 vs raw pollinations
0/6 on the free pool. The spec sheets state this per model — the gateway
refuses to let its own marketing lie to you.

## Try it in 60 seconds

```bash
./run.sh                     # docker compose up -d (or: ./run.sh native)

# keyless image, no key needed at all
curl -s http://localhost:3000/v1/images/generations \
  -H "Authorization: Bearer <GATEWAY_KEY>" -H "Content-Type: application/json" \
  -d '{"model":"image-fast","prompt":"a red fox in snow","size":"512x512"}' | jq -r '.data[0].url'

# free motion video (storyboard → keyframes → ffmpeg)
curl -s http://localhost:3000/v1/videos/generations \
  -H "Authorization: Bearer <GATEWAY_KEY>" -H "Content-Type: application/json" \
  -d '{"model":"motion-1","prompt":"a cat walking through a sunny garden","seconds":4}' | jq -r '.url'
```

The dashboard at `http://localhost:3000/` shows lane health and lets you paste
additional free keys at runtime (they probe, then join the racing pool).
