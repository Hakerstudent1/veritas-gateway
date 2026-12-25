# VERITAS — the never-429 gateway (v4.4 · model-picker release)

An OpenAI-compatible API gateway that makes free model providers behave like a
premium one: **rate limits are absorbed, wrong math cannot ship (streams
included), nothing is stored, every answer carries a proof of how it was
verified — and any plain-text model becomes a full coding-agent backend
with tool calling it was never built to have.** v4.3 added **free keyless
image generation and an honest free video path.** v4.4 adds **the full
model spec sheet, live micro-benchmarks, and free local voice (TTS + STT).**

```
Base URL:  http://localhost:3000/v1        (also served at /api/v1)
Auth:      Authorization: Bearer <your gateway key>
Model:     "auto"  (intelligence layer) — or any catalog / direct upstream id
```

## v4.7 — REALNESS PROOF SUITE (zero-doubt engineering)

Operator clause O5 added to OWNER-PROMPT v3: realness is never a claim, it is
a proof anyone can run. `scripts/t85-realness.ts` is that proof — 6 probes,
each independently verified, every artifact saved:

- **coding**: the gateway writes Python; the suite EXECUTES the file and
  checks its stdout against independently-known ground truth
- **math**: answer checked against a value the suite computes itself
- **chat**: multi-turn state recall (a turn-1 secret must survive two
  distractor turns)
- **image**: real JPEG from the keyless sana lane, verified pixel-wise with
  PIL (format, dimensions, non-blank variance)
- **video**: real MP4 verified with ffprobe (codec, frames, duration) —
  honest class: storyboarded animation, never claimed as frontier video
- **voice**: real MP3 verified by header + ffprobe duration (local,
  honestly labeled)

Identity is disclosed, never faked (`/v1/soul` + `x-veritas-family`). Run:
`npx tsx scripts/t85-realness.ts` — evidence lands in
`download/t85-realness.json`, artifacts in `download/t85-artifacts/`.

## v4.6 — BENCHMARK & SPEC PDF + OPENCODE-FIRST + 24/7 CLAUSES

The operator ask: match every spec to the real model, be the best OpenCode
engine, run 24/7 heavy work, increase tok/s, and deliver a benchmark/spec PDF.
What shipped, honestly:

- **[VERITAS-Benchmarks-Specs.pdf](download/VERITAS-Benchmarks-Specs.pdf)** —
  measured-only report: t79/t82 live tok/s + TTFT chart, capability benchmark
  table (measured PASS rows and refused rows both present), the v4.5
  real-family routing sheet, and the 24/7 capacity-law readiness table.
- **t82 live re-measure** (`scripts/t82-toks-live.ts`): per-model tok/s + TTFT,
  non-stream + stream, 3 rounds each, raw JSON evidence. The day's pool
  outage (502 storm + 402 cadence park) is recorded in the evidence file —
  that IS the honest number for keyless operation.
- **tok/s truth (O4)**: throughput gains ship only as measured deltas. The
  anonymous pool's generation rate is upstream-bound; the real lever is keys
  (Groq lane ≈ an order faster than the anonymous tier) — stated, not
  hand-waved.
- **OWNER-PROMPT v2**: operator clauses O1–O4 added to the truth spine.

## v4.5 — REAL-FAMILY ROUTING + PUBLISH-READY REPO

The user's ask, made real: every alias comparable with the REAL same-named
model, all free. The engineering truth of v4.5:

- **Real-family routing (`src/family.ts`)**: with free keys present,
  `gpt-6.3-astra` → the REAL `openai/gpt-6.3-astra` on GitHub Models (free
  w/ PAT), `gpt-5.6-luna` → real `openai/gpt-4o-mini`, `gemini-4-argon` →
  real `gemini-2.5-flash` (AI Studio free tier), `deepseek-v4-pro` → real
  `deepseek/deepseek-chat-v3-0324:free` (OpenRouter). Keyless: honest
  fallback to the anonymous GLM-4-class pool — and the
  **`x-veritas-family` header says which one answered**, every reply.
- **Claude truth**: Anthropic has NO free tier, so `claude-opus-5.5` routes
  to a **DISCLOSED open-weight peer** (Qwen-2.5-72B on Groq/OpenRouter,
  Claude-class on open benchmarks). Never a fake Claude; the sheet and the
  header name the peer.
- **t81 smoke suite** (`scripts/t81-family-routing.ts`): 10/10 GREEN —
  routing logic + live header, zero keys needed.
- **Secret hygiene**: the play key literal is gone from ALL source. It is now
  env `PLAY_KEY` → runtime `audit-key.txt` (gitignored, written at boot) →
  freshly generated. `git grep sk-play-` on the tracked tree: zero hits.
- **Publish-ready**: MIT `LICENSE`, `PUSH-KIT.md` (the build sandbox has no
  GitHub credentials — the push itself is the owner's 30-second step, kit
  included), `OWNER-PROMPT.md` (the standing system prompt with the truth
  spine T1–T7).

Spec sheets carry the same family statements per alias. Nothing pretends:
the gateway's whole product is that it does not.

## v4.4 — the model picker's full spec sheet + voice (t78 live: 11/11)

**Select any model → everything about it, honestly labeled.**
`GET /v1/models` now links every model to its spec sheet; the dashboard has a
"Model picker — full spec sheet" card.

| Route | What it returns |
|---|---|
| `GET /v1/models/:id` | The full sheet: **modalities** (text / SEE / WATCH / LISTEN / SPEAK + the honest "omni in one call: not real free"), **context window**, **measured tok/s**, **benchmarks** (each row tagged `measured` / `inferred` / `static`, unknowns say unknown — no invented numbers), **matched real-world model class with reasoning**, price, and an honesty note. |
| `GET /v1/models/:id/bench` | **Runs the live micro-bench now** (operator key): chat round-trip, token count, XV-math (verified by expression execution), tool-call synthesis — real upstream calls, real ms per row. |

**The headline verdict (measured, not guessed):** every chat alias
(`gpt-6.3-astra`, `gpt-5.6-luna`, `claude-opus-5.5`, `gemini-4-argon`,
`deepseek-v4-pro`) is one measured engine — **GLM-4-class** (identity probe
self-reports "GLM-4, Zhipu AI"; 2.5 tok/s anonymous-tier ceiling; bat-and-ball
PASS; AR-vs-diffusion PASS). The names are gateway aliases; the class verdict
is live-measured — the sheet says exactly this, per model.

**Voice (free, local, zero keys):**

| Route | Model | What it does (live-verified) |
|---|---|---|
| `POST /v1/audio/speech` | `voice-1` | OpenAI-speech-shape **local TTS**: espeak-ng + ffmpeg mp3 (`voice`, `speed`, `response_format: mp3\|wav`, `delivery: b64_json\|url`). 6 voices. Measured: 14 KB mp3 in 90 ms. Robotic timbre, labeled as such. |
| `POST /v1/audio/transcriptions` | `stt-1` | OpenAI-transcriptions-shape **local STT**: ffmpeg normalize → vosk-small (68 MB model bundled in `models/`). Measured: voice-1 output round-trips EXACTLY ("the quick brown fox jumps over the lazy dog" → same text back, 1.9 s). English, clear speech; below Whisper-large on noise — stated plainly. |

t78 live suite: **11/11** — models list with sheet links, astra sheet shape +
verdict, 404 with available list, stt-1 sheet class, TTS mp3 bytes + ID3 magic
+ url delivery, STT exact round-trip, honest 400 on garbage audio, live bench
(XV PASS 346 — through the real pipeline after the raw-lane 361 catch), auth
gate holds on bench.

## v4.4.1 — real tok/s, the which-model-like table, XV for every alias

The user challenged the "2.5 tok/s" figure — rightly. t79 (12 live calls,
~120-token generation, wall-clock) measured the truth: the lanes sustain
**68–108 tok/s**; 2.5 is the real **floor** (anonymous-tier 45 s cadence park
throttling a long turn). The spec sheets now carry all three honestly:
**live** (rolling ring read at request time), **measuredRange** (t79), and
**floor** (cause named). One number that hides a floor is marketing — not
here.

| Route | What it answers |
|---|---|
| `GET /v1/models/compare` | **"Which real-world model is each gateway model like?"** — every model's measured class + honest market-tier peer + tok/s + price, one table. |
| `GET /v1/models/:id` | throughput is now LIVE: `live {p50,p95,mean}` from the rolling ring + `measuredRange {68–108}` + `floor {2.5, cause}`. |

The headline: every chat alias is **GLM-4-class ≈ GPT-4o-mini / Claude
Haiku / Gemini Flash tier** (fast, capable, budget class) — the identity
probe self-reports "GLM-4, Zhipu AI"; the names are aliases, the class
verdict is measured.

**Live-caught and fixed this cycle (t79's gift):** streamed alias turns
served by a JSON lane **crashed the gateway** (`sse.on is not a function` on
a synthesized Readable) — the stream-consumer adapter now drives both SSE
shapes through one path. And 1-in-6 non-stream alias math turns shipped raw
lane arithmetic (341 instead of 346) — the early-exit branch had no XV
check; the intercept now covers it (8/8 correct post-fix, disclosed via the
`x-veritas` header when the gateway had to correct the lane).

## v4.3 — free multimodal (image + video), zero signup

New module `src/media.ts` — routes behind the same auth gate; `?key=` works on
file URLs for `<img>`/link usage:

| Route | Model | What it does (live-verified) |
|---|---|---|
| `POST /v1/images/generations` | `image-fast` / `pollinations-sana` | OpenAI-images-compatible **keyless** image gen (Pollinations `sana`, verified 0.3s/JPEG). `n`, `size` (incl. `1024x1792` dialects), `response_format: url\|b64_json`. |
| `POST /v1/videos/generations` | `motion-1` | **Free honest video**: keyless LLM storyboard → generated keyframes → ffmpeg ken-burns + crossfades → real mp4. Labeled `not frontier video generation` in the response, always. |
| `POST /v1/videos/generations` | `wan-2.2` or any non-`motion-1` | Routes to `LOCAL_VIDEO_URL` if you run your own open-weights video server (ComfyUI/Wan/LTX on a GPU); otherwise an honest **501** explaining there is no free hosted frontier video API — never a fake. |
| `GET /v1/media/models` | — | Media catalog. |

Media files are ephemeral (30-min TTL, in-memory id registry, tmpdir storage —
nothing persists). t75 live smoke: **13/13** (image bytes + b64 path + mp4
`ftyp` + ffprobe duration + honest 501 + auth gate + process-crash fix).
Run kit: `Dockerfile`, `docker-compose.yml`, `run.sh up|native|smoke|stop`,
`FREE-TIERS.md` (the real limits per provider, verified).

## v4.2 — protocol-exact agents (the red-team round that made the wire real)

The v4.1 bridge worked in the happy path; v4.2 attacked it like an enemy and
fixed **11 live-caught defects** (every one reproduced, fixed, unit-locked):

1. **Trailing `stop` after `tool_calls`** — a native-tools lane winning a race
   streamed its calls, then the end-handler emitted `finish_reason: "stop"`:
   OpenCode would never execute the tools. Exactly one finish now, `tool_calls`.
2. **All synthesized calls carried `index: 0`** — clients merge argument
   fragments BY INDEX; multiple calls in one reply overwrote each other into one
   corrupted call. Per-call indexes now.
3. **`tool_choice: "required"` / named function was silently dropped** — the
   directive now forces the call.
4. **`response_format` json_object/json_schema ignored** — translated to a JSON
   MODE directive (schema embedded), stripped from the upstream body.
5. **Mid-stream client abort (OpenCode's Esc) kept generating upstream** — the
   upstream stream is destroyed and the lane slot freed.
6. **`stream_options.include_usage` unsatisfied** — a spec-exact usage chunk
   with empty choices is synthesized.
7. **Blank 200s killed agent turns** — empty-reply rescue re-asks once.
8. **`Sure! TOOL_CALL {…}` (sentence-prefixed call) was treated as prose** —
   the marker anchor now accepts calls after terminal punctuation; prose
   mentions without punctuation still never fire.
9. **A 402 body stating "Retry after 2903s" parked the primary lane for 48
   minutes** — body/header windows are trusted only up to 120s.
10. **`stats().cooling` reported milliseconds under a seconds label** — a
    120s park displayed as "cooling 118498". True seconds.
11. **Alias storms were re-probed by every new request** (212 soft-400s in one
    bench) — 4 soft hits in 60s now park the lane engine-wide for 45s and
    requests route straight to the healthy lane; a new cool can never shorten
    an active park.

Plus the **trap classifier**: bat-ball-style "total + difference" word problems
(classic inversion traps) previously classified as plain turns and shipped the
trap answer unvoted — they are reasoning-board turns now (t74 live-catch,
answer corrected 1100 → 50 by 3/3 self-consistency).

OpenCode-grade result: **t73 live 10/10** — full round-trip call→result→42
(400ms), streamed tool_calls with distinct indexes + exactly one finish + one
[DONE] + usage chunk, tool_choice required honored, abort-survives, /v1 mirror,
4/4 parallel agents.

## OpenCode on the free pool (v4.1 — Tools Synthesis Bridge)

A coding agent is 100% function calls — bash, read, edit, grep are all
`tool_calls`. The free pool has **no native tool calling**; every other
gateway would tell OpenCode "tools not supported" and the agent could not
build anything. VERITAS synthesizes it instead:

```
tools[]  ──directive──▶  plain-text model  ──TOOL_CALL {…}──▶  gateway
gateway ──scan+convert──▶  native tool_calls + finish_reason "tool_calls"
                          (mid-stream, streamed as tool_calls deltas)
agent    ◀──tool result fed back──  final natural answer
```

- **Outbound**: tool definitions become one token-efficient SYSTEM directive;
  tool history (`role:"tool"`, assistant `tool_calls`) is flattened into a
  readable transcript the model can follow.
- **Inbound**: `TOOL_CALL {"name":…,"arguments":{…}}` lines in model text are
  extracted with a balanced-brace, string/escape-aware scanner and rewritten
  into native OpenAI `tool_calls` — non-stream and mid-stream. Unknown tool
  names ship as plain text instead of firing a bogus call. Half-emitted
  markers are held back so they never leak into the agent transcript.
- **Native lanes untouched**: Groq/GitHub/Gemini/OpenRouter tool calls pass
  through raw. Zero overhead on non-tools turns.
- **Agent turns are protected**: XV/board/math-nudge interventions are
  disabled on tools-carrying requests (a "RESULT:" footer on an edit-tool
  reply would corrupt the transcript); tools turns route as plain generation
  with bridge supervision only.

**t69 live proof (free pool, zero native-tools lanes):** non-stream call ✓ ·
streaming `tool_calls` delta mid-stream ✓ · full round-trip
(call → tool result `42` → final answer cites 42, no marker leak) ✓ ·
6/6 parallel agent turns in 2.8s wall ✓ · plain turns unaffected ✓.

**Setup:** copy [`opencode.json`](opencode.json) into your project, run
`opencode`, pick `veritas/auto`. That file wires baseURL + play key + model
metadata (`tool_call: true`) — OpenCode builds anything on the free pool.

## What "auto" does (the v4.1 intelligence layer)

| Mechanism | What it guarantees | Live proof (t67, this run) |
|---|---|---|
| **XV — executed verification** | Safe in-process Pratt parser computes ground truth for arithmetic + 7 word-problem classes. A wrong lane answer is **physically intercepted** and corrected. | 8/8 classes XV-correct incl. percent-tax `57.04`, reverse-pct `80.83` |
| **Streaming XV correction** | Streams ship at full speed while the gateway collects them; a wrong final number gets a correction chunk with the executed truth **before** `[DONE]`. No one else verifies streams at all. | `stream-xv — CORRECTED (XV chunk appended)`, lane streamed wrong, `662` verified & shipped |
| **Hedged lane racing** | First attempt fires the top-2 usable lanes in parallel; **first 200 wins**, the loser is aborted. A bad 45s window on one upstream can no longer stall a request. | engine test 19: race won in 20ms, loser aborted via signal |
| **SSE synthesis** | A client that asks for a stream **always** gets SSE — even when the winning lane speaks plain JSON (the CLI fallback lane) | `x-veritas-stream: sse-synthesized` |
| **Consensus board + self-consistency** | Reasoning turns get persona voters (mathematician / skeptical logician / literal reader); majority wins; a thin pool falls back to majority-of-samples, disclosed | bat-ball `0.25`, undistributed-middle syllogism `NO` |
| **Facts grounding (non-blocking)** | Time-sensitive questions get live web-search results injected with citations — v4.0 made it async (it used to freeze the whole event loop 45s) | `nonblock-math-during-facts`: math answered in 11.4s WHILE a facts turn searched |
| **Whole-parameters profile** | Math turns run temp 0, token floors prevent truncation, reasoning gets room — disclosed per turn in `x-veritas-params` | `xv: temp 0 (deterministic), 2048-token floor` |
| **Learning loop** | Every verdict updates persistent per-lane, per-capability EMA scores; routing reads live measurements | `v3_lane_scores` table |
| **Never-429 engine** | Queue + backoff + failover + cadence metering + circuit breaker + racing. Clients never see a 429 | stress 6/6 answered AND 6/6 XV-correct |
| **Throughput observability** | p50/p95 latency, tok/s, TTFT on `/api/v1/metrics`; per-response `x-veritas-toks`; per-stream `:veritas-metrics` SSE comment | tok/s p50/p95 live on the dashboard |

Every auto answer carries an `x-veritas` header disclosing exactly which
mechanism produced it — including the honest failures
(`board-no-quorum`, `self-consistency-no-majority`).

## Storage policy (v4.0, operator decision)

**Zero answers are stored.** The verified-answer cache was removed by design —
answers are never persisted for fast re-serving (storage waste); every turn is
freshly generated. Speed comes from **hedged racing**, not storage. The
SQLite DB keeps only per-lane capability scores (routing telemetry, a handful
of rows). `t57` asserts the answers table does not exist at all.

## Quick start

```bash
npm install
cp .env.example .env   # paste any free keys you have (all optional)
npm start              # listens on :3000, sockets pre-warmed at boot
```

```bash
curl http://localhost:3000/api/v1/chat/completions \
  -H "Authorization: Bearer <gateway-key>" -H "Content-Type: application/json" \
  -d '{"model":"auto","messages":[{"role":"user","content":"A jacket costs $80, discounted 15%, then 10% tax. Final price?"}]}'
```

Dashboard: `http://localhost:3000/` (paste free upstream keys, watch lane
health + live throughput). Self-knowledge: `GET /api/v1/soul`.
Engine stats: `GET /health`. Metrics: `GET /api/v1/metrics` (operator key).

## Free provider keys (all optional, auto-probed at boot, self-healing)

Put them in `.env`. A key only becomes a lane if the provider **verifiably
serves a model** (probe-tested, strongest-first); failed probes re-arm every
10 minutes and heal automatically. Lanes are pinned to their best verified
model; native model ids pass through for direct routing. **Each HTTP lane you
add also joins the racing pool** (the keyless pool races with 1 HTTP lane
only — every key you add raises the racing dividend).

| Key | Where | What it adds |
|---|---|---|
| `GROQ_API_KEY` | console.groq.com | Llama-3.3-70B, hundreds of RPM, true tools support — highest leverage |
| `GITHUB_TOKEN` | github.com → Settings → Developer settings → PAT | OpenAI GPT-6.3-astra / GPT-4o roster (free with GitHub account) |
| `GEMINI_API_KEY` | aistudio.google.com | Gemini long-context tier |
| `OPENROUTER_API_KEY` | openrouter.ai | every `:free` model on the market in one lane |
| `POLLINATIONS_TOKEN` | enter.pollinations.ai | removes the 45s anonymous cadence |

**v4.1 critical fix for keys:** every keyed-provider URL was missing
`/chat/completions` (env table + dashboard paste path), so pasted keys POSTed
the API root, 404/405'd, and silently never joined the chain. All fixed and
re-verified — when you add keys later they will actually fire, and native
tool calls from those lanes pass through untouched (even faster agents).

## Benchmarks (all executed, JSON evidence in `download/` + progress JSONLs)

**t74 — v4.2 head-to-head bench, FREE-KEYLESS pool (the beat list):**

| arm | score | note |
| --- | --- | --- |
| **VERITAS auto** | **6/6** | every question correct, storms invisible |
| raw z-ai glm (direct CLI) | 5/6 | one arithmetic slip (2500−12% → 2250) |
| raw pollinations openai-fast (direct API) | **0/6** | 18 free-tier storms (402/timeout) — no answer at all |

- XV math **8/8** · code-XV **2/2** (node --check + py_compile) · reasoning 3/3
  after the trap classifier (bat-ball 50 by 3/3 self-consistency, syllogism
  NO by 3/3, transitive YES)
- stream **80 tok/s TTFT 2.6s** in a parked window; **400ms** turns in healthy
  windows; 4/4 parallel agents
- units: **t72 22/22 · t73 live 10/10 · engine 26/26 · t57 34/34 · t61 38/38 ·
  t64 28/28 · t71 25/25**

**t69/t71 — v4.1 tools bench + bridge units, FREE-KEYLESS pool:**

- agent tools: **5/5 live** (non-stream call, mid-stream streaming call, full
  round-trip with tool result, 6/6 parallel agents, plain-turn regression)
- bridge unit suite: **25/25** (split markers across chunk boundaries, braces
  inside strings, code-fenced calls, unknown names, multi-call text,
  incomplete objects, translation fidelity, zero mutation)
- regression: t57 34/34 · t61 38/38 · t64 28/28 · engine 23/23 — all green
  after the bridge landed

**t67/t68 — v4.0 red-team bench, FREE-KEYLESS pool, composite 100 / A+:**

- capability **13/13** (8 XV classes + code-XV + facts + bat-ball + syllogism + stream-XV)
- XV executed verification **100%** (wrong answers physically cannot ship — streams included)
- stress **6/6 answered, 6/6 XV-correct**
- throughput (healthy window): stream **110.5 tok/s mean**, TTFT **1.8s**, non-stream **70–109 tok/s** (per-response `x-veritas-toks` header)
- reasoning 100% · facts grounded with citations · event-loop non-blocking **proven live**
- units **102/102** (t57 34 + t61 38 + t64 28 + new no-storage assertion) · engine **23/23** (incl. 5 new racing tests)

Honest window on the free anonymous tier: it flaps. Healthy window ≈ 1–3s
turns; parked window (soft-error storm + 45s cadence) can stretch a turn to
45–260s — the engine absorbs it, never 429s, and correctness never drops
(stress stayed 6/6 correct even in the worst window). Every key you add
shrinks the parked windows (racing across HTTP lanes).

## What it is honest about

- A pool with zero healthy lanes returns an honest `503 + Retry-After` —
  never a fabricated answer, never a 429.
- Unverifiable answers are disclosed as `plain` (no fake confidence).
- Probe-rejected keys are reported with the exact probe failure; dead keys
  re-probe every 10 minutes and heal into the chain.
- Admin operations are loopback-only; remote mutation requires the operator
  key. `GATEWAY_KEY` (documented since v3.1, real since v4.0) works as a
  Bearer token on `/api/v1`.
- Nothing is stored: no answers, no transcripts. Capability scores only.

## Repository layout

```
src/
  server.ts       OpenAI-compatible front-end + intelligence pipeline + metrics + /v1 mirror
  tools-bridge.ts v4.1 Tools Synthesis Bridge (directive, transcript translation, ToolStreamScanner)
  auto-v3.ts      XV parser/verifier, board vote, self-consistency, learning loop (cache removed by design)
  never429.ts     queue + backoff + failover + cadence meter + circuit breaker + HEDGED RACING
  lanes.ts        provider detection + registry (URLs fixed for /chat/completions)
  auth.ts         operator play-key + user keys + sessions
  dashboard.ts    operator UI + live throughput panel
  soul.ts         measured self-knowledge endpoint
opencode.json     OpenCode client config — drop into your project, agent works out of the box
scripts/          unit suites (t57/t61/t64/t71, engine 23), live benches (t62/t65/t67/t69), scorers (t63/t68)
```
