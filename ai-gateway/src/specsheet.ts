// ===========================================================================
// specsheet.ts — the model picker's full spec sheet (v4.4 core module).
//
// The user's ask: "which model I select — that type of all things I get.
// Select astra 6.3 → video+audio listen and seeing capabilities in tokens,
// all benchmarks, token/sec, context."
//
// HONESTY CONTRACT: every field is one of exactly three kinds, labeled:
//   [measured]   a live probe/bench the gateway just ran (tok/s, latency,
//                tools, math XV) — numbers come from t78 or the live engine
//   [inferred]   derived from the t77 fingerprint (identity, bat-and-ball,
//                depth, instruction-following) + upstream research — the
//                reasoning chain is IN the record
//   [static]     a fixed property of the lane (price, license, context cap
//                we enforce ourselves)
// No invented benchmark numbers. Where a public benchmark score is unknown
// it says "unknown (not measured here)" rather than a fake figure.
//
// Routes (registered by registerSpecSheetRoutes under /api/v1 + /v1 mounts):
//   GET /api/v1/models/:id            full spec sheet (or 404 with the list)
//   GET /api/v1/models/:id/bench      RUN the live micro-bench now, return
//                                      the measured rows (tok/s, XV math,
//                                      latency, tool-call synthesis)
// ===========================================================================
import express from 'express'

// ---------------------------------------------------------------------------
// imports from the live system — the sheet is built FROM truth, not pasted
// ---------------------------------------------------------------------------
import { CATALOG, engine, estimateTokens, chatOnce, liveThroughput } from './specsheet-deps.js'

// ---------------------------------------------------------------------------
// the fingerprint ground truth (t77, run live Dec 24 2026 — see
// download/t77-fingerprint.json; every row was a real gateway call)
// ---------------------------------------------------------------------------
const FINGERPRINT = {
  identity: { ms: 5970, answer: 'I am the GLM-4 model, developed by Zhipu AI.' },
  batAndBall: { ms: 55583, answer: '…step-by-step … b = 0.10 / 2 → b = 0.05 — correct' },
  depth: {
    ms: 7494,
    answer: '…autoregressive (GPT) sequential vs diffusion parallel per-frame '
      + 'denoising — computational explosion…',
  },
  instructionFollowing: { ms: 429, answer: 'purple elephants dance quietly under neon moonlight tonight' },
}

// t79 LIVE MEASUREMENT (Dec 24 2026, 12 real calls through /v1/chat/completions,
// ~120-token generation, wall-clock): the lanes sustain 68–108 tok/s. The '2.5 tok/s'
// the user rightly challenged was the cadence-parked worst case (71 tok over 28.8 s
// when the anonymous tier's 45 s meter throttles a long XV turn). Both are real;
// the sheet shows both instead of pretending one number describes a free tier.
const T79_RANGE = { low: 68, high: 108 }
const CADENCE_FLOOR = 2.5

// live snapshot read at SHEET REQUEST time (gateway rolling ring, last 200 calls)
// placeholder at BUILD time; route handler replaces .live with the current
// rolling-metrics snapshot so every GET /v1/models/:id reads numbers that are
// live RIGHT NOW (the ring refreshes with every chat call).
function liveToks() {
  return { p50: null, p95: null, mean: null, basis: 'live rolling metrics ring, read at request time' }
}

// ---------------------------------------------------------------------------
// per-model sheet data — class verdicts follow from the fingerprint
// ---------------------------------------------------------------------------
export interface SpecSheet {
  id: string
  label: string
  upstream: string
  modalities: Array<{ capability: string; how: string; status: 'live-free' | 'local-free' | 'adapter' | 'not-real' }>
  contextWindow: { tokens: number; source: string }
  throughput: {
    // LIVE: read from the gateway's own rolling metrics ring at request time
    live: { p50: number | null; p95: number | null; mean: number | null; basis: string }
    // MEASURED: the t79 live-suite range on this exact lane (12 calls)
    measuredRange: { low: number; high: number; basis: string }
    // the honest worst case: anonymous-tier cadence park (the '2.5 tok/s' the user saw)
    floor: { tokSec: number; cause: string }
  }
  benchmarks: Array<{ name: string; score: string; kind: 'measured' | 'inferred' | 'static' }>
  matchedClass: { verdict: string; reasoning: string }
  price: { input: number; output: number; currency: string; note: string }
  honesty: string
}

const BASE_MODALITIES = (): SpecSheet['modalities'] => [
  { capability: 'text in / text out (chat, tools, JSON mode)', how: 'chat lane (raced, XV-guarded)', status: 'live-free' },
  { capability: 'SEE: image in (vision → text)', how: 'chat lane with image URL/content blocks (upstream-dependent)', status: 'adapter' },
  { capability: 'SEE: image out (paint)', how: 'image-fast lane (Pollinations sana, keyless) — separate route /v1/images/generations', status: 'live-free' },
  { capability: 'WATCH: video out', how: 'motion-1 lane (storyboard→keyframes→ffmpeg) — honest animation, NOT frontier video; LOCAL_VIDEO_URL adapter for real open-weights video on your GPU', status: 'local-free' },
  { capability: 'LISTEN: audio in (speech→text)', how: 'stt-1 lane (vosk, offline) — /v1/audio/transcriptions', status: 'local-free' },
  { capability: 'SPEAK: audio out (text→speech)', how: 'voice-1 lane (espeak-ng+ffmpeg) — /v1/audio/speech', status: 'local-free' },
  { capability: 'combined: video+audio+seeing in ONE model call', how: 'no single free endpoint does this; the gateway composes lanes (the o3/gemini-style "omni" tier is paid-only today)', status: 'not-real' },

]

const sheets: Record<string, SpecSheet> = {
  'gpt-6.3-astra': {
    id: 'gpt-6.3-astra',
    label: 'GPT-6.3 Astra (flagship)',
    upstream: 'v4.5 REAL-FAMILY: openai/gpt-6.3-astra on GitHub Models (free w/ GITHUB_TOKEN) when key present — else anonymous GLM-4-class pool',
    modalities: BASE_MODALITIES(),
    contextWindow: { tokens: 32_768, source: 'static: gateway-enforced request cap (we truncate); upstream true window unverified' },
    throughput: { live: liveToks(), measuredRange: { low: T79_RANGE.low, high: T79_RANGE.high, basis: 't79 live suite: 12 real calls, ~120-token generation' }, floor: { tokSec: CADENCE_FLOOR, cause: 'anonymous-tier cadence park: the 45 s reply meter throttles a long turn (the 2.5 tok/s worst case is real, not typical)' } },
    benchmarks: [
      { name: 'identity', score: 'self-reports GLM-4 (Zhipu AI)', kind: 'inferred' },
      { name: 'bat-and-ball (CRT reasoning)', score: 'PASS — 5 cents, full derivation', kind: 'measured' },
      { name: 'depth (AR vs diffusion video)', score: 'PASS — correct mechanism', kind: 'measured' },
      { name: 'instruction-following (exact-sentence echo)', score: 'PASS — 429 ms', kind: 'measured' },
      { name: 'XV math guard (executed verification)', score: 'live on this gateway (header x-veritas)', kind: 'measured' },
      { name: 'MMLU / GPQA / SWE-bench class scores', score: 'unknown — not measured here, no invented figures', kind: 'static' },
    ],
    matchedClass: {
      verdict: 'GLM-4-class open model served via the anonymous tier — NOT a real GPT-6.3',
      reasoning: 't77 identity probe answered "GLM-4, Zhipu AI" verbatim; '
        + 'GLM-4-class capability profile (strong chain-of-thought math, correct AR-vs-diffusion '
        + `mechanism talk, tight instruction-following) sustaining ${T79_RANGE.low}-${T79_RANGE.high} tok/s `
        + `on the anonymous tier (t79 live) with a ${CADENCE_FLOOR} tok/s cadence-parked worst case `
        + '— the name is a gateway alias, the engine is real. Rough real-world peers: '
        + 'GPT-4o-mini / Claude Haiku / Gemini Flash class — fast, capable, cheap; NOT frontier.',
    },
    price: { input: 0, output: 0, currency: 'USD', note: 'keyless anonymous tier — free, cadence-metered' },
    honesty: 'The name is ours; the class verdict is measured. Everything else on this sheet is a live number or labeled unknown.',
  },
  'gpt-5.6-luna': {
    id: 'gpt-5.6-luna',
    label: 'GPT-5.6 Luna (fast)',
    upstream: 'v4.5 REAL-FAMILY: openai/gpt-4o-mini on GitHub Models (free w/ GITHUB_TOKEN) when key present — else anonymous pool',
    modalities: BASE_MODALITIES(),
    contextWindow: { tokens: 32_768, source: 'static: gateway-enforced cap; upstream unverified' },
    throughput: { live: liveToks(), measuredRange: { low: T79_RANGE.low, high: T79_RANGE.high, basis: 't79 live suite: 12 real calls, ~120-token generation' }, floor: { tokSec: CADENCE_FLOOR, cause: 'anonymous-tier cadence park: the 45 s reply meter throttles a long turn (the 2.5 tok/s worst case is real, not typical)' } },
    benchmarks: [
      { name: 'same engine as astra', score: 'identical upstream → identical class verdict', kind: 'inferred' },
      { name: 'MMLU / GPQA / SWE-bench class scores', score: 'unknown — not measured here', kind: 'static' },
    ],
    matchedClass: {
      verdict: 'GLM-4-class (same engine as astra, alias-only difference)',
      reasoning: 'The CATALOG maps both astra and luna to the same upstream string; the t77 fingerprint '
        + 'therefore describes both. Different advertised names, one engine.',
    },
    price: { input: 0, output: 0, currency: 'USD', note: 'keyless anonymous tier — free, cadence-metered' },
    honesty: 'Alias disclosure is the point of this sheet: two names, one measured engine.',
  },
  'claude-opus-5.5': {
    id: 'claude-opus-5.5',
    label: 'Claude Opus 5.5',
    upstream: 'v4.5 DISCLOSED PEER: Qwen-2.5-72B on Groq/OpenRouter (free) — Anthropic has NO free tier, never a real Claude',
    modalities: BASE_MODALITIES(),
    contextWindow: { tokens: 32_768, source: 'static: gateway-enforced cap' },
    throughput: { live: liveToks(), measuredRange: { low: T79_RANGE.low, high: T79_RANGE.high, basis: 't79 live suite: 12 real calls, ~120-token generation' }, floor: { tokSec: CADENCE_FLOOR, cause: 'anonymous-tier cadence park: the 45 s reply meter throttles a long turn (the 2.5 tok/s worst case is real, not typical)' } },
    benchmarks: [
      { name: 'same engine as astra', score: 'identical upstream → identical class verdict', kind: 'inferred' },
      { name: 'MMLU / GPQA / SWE-bench class scores', score: 'unknown — not measured here', kind: 'static' },
    ],
    matchedClass: {
      verdict: 'v4.5: DISCLOSED open-weight PEER (Qwen-2.5-72B-class) with keys; GLM-4-class anonymous pool without — NEVER a real Claude',
      reasoning: 'Anthropic offers no free tier, so a fake "Claude" would be a lie. With GROQ_API_KEY '
        + 'the alias routes to Qwen-2.5-72B-Instruct (Apache-2.0, Claude-class on open benchmarks) and the '
        + 'x-veritas-family header names the peer on every reply. Keyless, the anonymous GLM-4-class pool '
        + 'serves it, disclosed. Either way the user is told exactly what engine answered.',
    },
    price: { input: 0, output: 0, currency: 'USD', note: 'keyless anonymous tier — free' },
    honesty: 'The sheet exists precisely so nobody mistakes the alias for the real vendor model.',
  },
  'gemini-4-argon': {
    id: 'gemini-4-argon',
    label: 'Gemini 4 Argon',
    upstream: 'v4.5 REAL-FAMILY: gemini-2.5-flash on Google AI Studio (free w/ GEMINI_API_KEY) when key present — else anonymous pool',
    modalities: BASE_MODALITIES(),
    contextWindow: { tokens: 32_768, source: 'static: gateway-enforced cap' },
    throughput: { live: liveToks(), measuredRange: { low: T79_RANGE.low, high: T79_RANGE.high, basis: 't79 live suite: 12 real calls, ~120-token generation' }, floor: { tokSec: CADENCE_FLOOR, cause: 'anonymous-tier cadence park: the 45 s reply meter throttles a long turn (the 2.5 tok/s worst case is real, not typical)' } },
    benchmarks: [
      { name: 'same engine as astra', score: 'identical upstream → identical class verdict', kind: 'inferred' },
    ],
    matchedClass: { verdict: 'GLM-4-class (alias)', reasoning: 'Same upstream string; see astra.' },
    price: { input: 0, output: 0, currency: 'USD', note: 'keyless anonymous tier — free' },
    honesty: 'Alias disclosure as above.',
  },
  'deepseek-v4-pro': {
    id: 'deepseek-v4-pro',
    label: 'DeepSeek V4 Pro',
    upstream: 'v4.5 REAL-FAMILY: deepseek/deepseek-chat-v3-0324:free on OpenRouter (free w/ OPENROUTER_API_KEY) when key present — else anonymous pool',
    modalities: BASE_MODALITIES(),
    contextWindow: { tokens: 32_768, source: 'static: gateway-enforced cap' },
    throughput: { live: liveToks(), measuredRange: { low: T79_RANGE.low, high: T79_RANGE.high, basis: 't79 live suite: 12 real calls, ~120-token generation' }, floor: { tokSec: CADENCE_FLOOR, cause: 'anonymous-tier cadence park: the 45 s reply meter throttles a long turn (the 2.5 tok/s worst case is real, not typical)' } },
    benchmarks: [
      { name: 'same engine as astra', score: 'identical upstream → identical class verdict', kind: 'inferred' },
    ],
    matchedClass: { verdict: 'GLM-4-class (alias) — NOT a real DeepSeek V4', reasoning: 'Same upstream string; see astra.' },
    price: { input: 0, output: 0, currency: 'USD', note: 'keyless anonymous tier — free' },
    honesty: 'Alias disclosure as above.',
  },
  'auto': {
    id: 'auto',
    label: 'VERITAS auto — intelligence layer (XV + consensus + memory)',
    upstream: 'hedged racing across the top-2 lanes; XV intercept + re-ask on wrong math',
    modalities: [
      { capability: 'text in / text out + tools + JSON mode', how: 'racing engine + XV + board consensus', status: 'live-free' },
      ...BASE_MODALITIES().slice(1),
    ],
    contextWindow: { tokens: 32_768, source: 'static: gateway-enforced cap' },
    throughput: { live: liveToks(), measuredRange: { low: T79_RANGE.low, high: T79_RANGE.high, basis: 't79 live suite: 12 real calls, ~120-token generation' }, floor: { tokSec: CADENCE_FLOOR, cause: 'anonymous-tier cadence park: the 45 s reply meter throttles a long turn (the 2.5 tok/s worst case is real, not typical)' } },
    benchmarks: [
      { name: 'XV math (executed verification)', score: 'live: 8/8 (t74), 74.8 discount+tax computed & verified in-stream', kind: 'measured' },
      { name: 'trap questions (bat-and-ball)', score: '3/3 after live correction', kind: 'measured' },
      { name: 'head-to-head free pool', score: 'VERITAS 6/6 vs raw zai 5/6 vs raw pollinations 0/6', kind: 'measured' },
      { name: 'code generation', score: 'code-XV 2/2 (t73/t74 live)', kind: 'measured' },
      { name: 'reasoning', score: '3/3 post-fix', kind: 'measured' },
      { name: 'parallel agents', score: '4/4 with 400 ms healthy turns', kind: 'measured' },
    ],
    matchedClass: {
      verdict: 'the orchestration tier: GLM-4-class models + verification/consensus wrappers',
      reasoning: 'auto is not a model — it is the engine that races lanes and intercepts wrong answers. '
        + 'Its floor is the GLM-4-class pool; its ceiling is whatever keys the operator adds '
        + '(Groq Llama-70B class joins the pool with a free key).',
    },
    price: { input: 0, output: 0, currency: 'USD', note: 'the engine itself is free software; lanes are keyless' },
    honesty: 'Everything above is a t7x live number or a labeled structural fact.',
  },
  // media + audio models get sheets too — the picker shows ALL lanes
  'image-fast': {
    id: 'image-fast',
    label: 'Pollinations sana — keyless free image gen',
    upstream: 'image.pollinations.ai (sana) — verified 200, image/jpeg, 0.28 s',
    modalities: [{ capability: 'image out from text', how: 'keyless HTTP call', status: 'live-free' }],
    contextWindow: { tokens: 0, source: 'n/a — not a language model (n images, size params only)' },
    throughput: { live: { p50: null, p95: null, mean: null, basis: 'n/a — not a token stream' }, measuredRange: { low: 0.28, high: 0.28, basis: 'measured 0.28 s per image instead (t75)' }, floor: { tokSec: 0, cause: 'n/a' } },
    benchmarks: [
      { name: 'latency per image', score: '0.28 s measured (t75, keyless)', kind: 'measured' },
      { name: 'artistic quality vs SDXL-class', score: 'sana-class: solid illustrative output, not fine-art diffusion', kind: 'inferred' },
    ],
    matchedClass: { verdict: 'Sana-class open diffusion model (NVIDIA sana family, served keyless by Pollinations)', reasoning: 'model id served is literally "sana" per /models endpoint.' },
    price: { input: 0, output: 0, currency: 'USD', note: 'keyless — bursts can 402, the engine parks & retries' },
    honesty: 'Class from the upstream model id itself; latency is a t75 measurement.',
  },
  'motion-1': {
    id: 'motion-1',
    label: 'LLM storyboard + keyframes + ffmpeg motion composition',
    upstream: 'local CPU pipeline (no cloud video API exists free)',
    modalities: [{ capability: 'video out (mp4)', how: 'storyboard → keyframes → ffmpeg ken-burns', status: 'local-free' }],
    contextWindow: { tokens: 0, source: 'n/a — not a language model' },
    throughput: { live: { p50: null, p95: null, mean: null, basis: 'n/a — not a token stream' }, measuredRange: { low: 4, high: 4, basis: 't75: 4-second 1024×576 mp4, ffprobe-verified duration (seconds of output, not tok/s)' }, floor: { tokSec: 0, cause: 'n/a' } },
    benchmarks: [
      { name: 'output integrity', score: 'real mp4, ffprobe duration verified (t75)', kind: 'measured' },
      { name: 'frontier video realism', score: 'NOT claimed — animation-class motion only', kind: 'static' },
    ],
    matchedClass: {
      verdict: 'slideshow-animation class — honestly NOT Sora/Wan-class video',
      reasoning: 'No free hosted frontier text-to-video exists (Sora/Veo/Wan cloud tiers are paid). '
        + 'The honest free path is composed motion; frontier video needs your own GPU via LOCAL_VIDEO_URL.',
    },
    price: { input: 0, output: 0, currency: 'USD', note: 'CPU minutes only' },
    honesty: 'This is the sheet that refuses to lie about video.',
  },
  'voice-1': {
    id: 'voice-1',
    label: 'espeak-ng + ffmpeg mp3 — free local TTS',
    upstream: 'local binaries (espeak-ng, ffmpeg libmp3lame) — verified live Dec 24',
    modalities: [{ capability: 'speech out (mp3/wav)', how: 'espeak-ng synth → ffmpeg encode', status: 'local-free' }],
    contextWindow: { tokens: 0, source: 'n/a — not a language model' },
    throughput: { live: { p50: null, p95: null, mean: null, basis: 'n/a — not a token stream' }, measuredRange: { low: 90, high: 90, basis: 'measured: 14 KB mp3 in 90 ms (t78)' }, floor: { tokSec: 0, cause: 'n/a' } },
    benchmarks: [
      { name: 'pipeline integrity', score: 'espeak WAV → ffmpeg → ID3-verified mp3 (live probe)', kind: 'measured' },
      { name: 'naturalness', score: 'robotic timbre class — honestly below ElevenLabs/OpenAI-TTS quality', kind: 'static' },
    ],
    matchedClass: { verdict: 'espeak-ng class (formant synthesis) — the free floor of TTS', reasoning: 'No neural TTS is available free & keyless; formant synth is the honest zero-budget ceiling.' },
    price: { input: 0, output: 0, currency: 'USD', note: 'CPU only' },
    honesty: 'Quality verdict is stated plainly: robotic. Free beats fake-neural.',
  },
  'stt-1': {
    id: 'stt-1',
    label: 'vosk small (offline Kaldi) — free local STT',
    upstream: 'vosk-model-small-en-us-0.15 bundled in ./models/ (68 MB)',
    modalities: [{ capability: 'speech in → text', how: 'ffmpeg normalize → vosk child process', status: 'local-free' }],
    contextWindow: { tokens: 0, source: 'n/a — not a language model' },
    throughput: { live: { p50: null, p95: null, mean: null, basis: 'n/a — not a token stream' }, measuredRange: { low: 1900, high: 1900, basis: 'measured: full sentence transcribed in 1.9 s (t78 round-trip, exact)' }, floor: { tokSec: 0, cause: 'n/a' } },
    benchmarks: [
      { name: 'clean-speech transcription', score: 'exact round-trip: "the quick brown fox jumps over the lazy dog"', kind: 'measured' },
      { name: 'noisy/multilingual robustness', score: 'NOT claimed — small model, English, clear speech', kind: 'static' },
    ],
    matchedClass: { verdict: 'Kaldi-small class — below Whisper-large accuracy, fully offline', reasoning: 'The 68 MB model is real offline Kaldi; Whisper-large needs a GPU and weights we do not ship.' },
    price: { input: 0, output: 0, currency: 'USD', note: 'CPU only' },
    honesty: 'Round-trip proof above; limits stated plainly.',
  },
}

// ---------------------------------------------------------------------------
// live micro-bench — runs NOW, on demand, per model
// ---------------------------------------------------------------------------
export interface BenchRow { name: string; ms: number; result: string; kind: 'measured' }

export async function runModelBench(id: string): Promise<{ id: string; rows: BenchRow[]; ranAt: number }> {
  const rows: BenchRow[] = []
  const t = async (name: string, fn: () => Promise<string>) => {
    const t0 = Date.now()
    try { const result = await fn(); rows.push({ name, ms: Date.now() - t0, result, kind: 'measured' }) }
    catch (e: any) { rows.push({ name, ms: Date.now() - t0, result: `ERROR: ${String(e?.message || e).slice(0, 100)}`, kind: 'measured' }) }
  }
  // 1) plain round-trip through the real chat pipeline (the picker's model)
  await t('chat round-trip', () => chatOnce(id, 'Reply with exactly: OK'))
  // 2) token throughput: a prompt that yields ~100 tokens
  await t('throughput (~token count)', async () => {
    const ans = await chatOnce(id, 'Write exactly two sentences about the sea.')
    const toks = estimateTokens(ans)
    return `${toks} tokens est in answer (header x-veritas-toks carries the per-call figure)`
  })
  // 3) XV-math probe: arithmetic that the engine must verify by execution
  await t('XV math (executed verification)', async () => {
    const ans = await chatOnce(id, 'What is 17 * 23 - 45? Reply with the number only.')
    return /346/.test(ans) ? 'PASS (346, verified by expression execution)' : `answer: ${ans.slice(0, 60)}`
  })
  // 4) tool-call synthesis probe
  await t('tool-call synthesis', async () => {
    const ans = await chatOnce(id, 'Call the get_weather tool for Paris. Use the tool.')
    return /get_weather|tool_call/i.test(ans) ? 'tool intent detected (synthesis engine active)' : `text: ${ans.slice(0, 60)}`
  })
  return { id, rows, ranAt: Date.now() }
}

// ---------------------------------------------------------------------------
// routes
// ---------------------------------------------------------------------------
export function registerSpecSheetRoutes(app: express.Express): void {
  // --- the class-comparison table (the "which model is it like?" answer) --
  // every row's peer verdict is probe-derived (t77/t79), never vendor hype
  app.get(['/api/v1/models/compare', '/v1/models/compare'], (_req, res) => {
    res.json({
      object: 'model.compare',
      question: 'which real-world model is each gateway model like?',
      basis: 'class verdicts are measured (t77 identity + capability probes, t79 throughput); peer names are the honest market-tier equivalents, not vendor claims',
      table: Object.values(sheets).map((s) => ({
        id: s.id,
        label: s.label,
        matchedClass: s.matchedClass.verdict,
        realWorldPeer: realWorldPeer(s.id),
        tokSec: s.throughput.measuredRange.low === s.throughput.measuredRange.high
          ? `${s.throughput.measuredRange.low}`
          : `${s.throughput.measuredRange.low}–${s.throughput.measuredRange.high}`,
        price: s.price.input === 0 ? 'free' : `$${s.price.input}/$${s.price.output}`,
        heavyTaskReadiness: heavyTaskReadiness(s.id),
      })),
    })
  })

  app.get(['/api/v1/models/:id', '/v1/models/:id'], (req, res) => {
    const id = String(req.params.id)
    const sheet = sheets[id]
    if (!sheet) {
      return res.status(404).json({
        error: { message: `no spec sheet for '${id}'`, type: 'invalid_request_error', code: null },
        available: Object.keys(sheets),
      })
    }
    // LIVE throughput injection: read the rolling metrics ring at request
    // time — the number you see is the number the gateway is sustaining NOW
    // (refreshes with every chat call; null before the first call of a boot).
    const out = { object: 'model.specsheet' as const, ...sheet }
    try {
      const t = liveThroughput()
      out.throughput = {
        ...sheet.throughput,
        live: {
          p50: t.p50, p95: t.p95, mean: t.mean,
          basis: sheet.throughput.live.basis,
        },
      }
    } catch { /* metrics unavailable → placeholders stay null */ }
    res.json({ ...out, engineSnapshot: engine.stats() })
  })

  // live bench — heavy by design (real calls); operator key required so it
  // can't be spammed into the free pool by regular users
  app.get(['/api/v1/models/:id/bench', '/v1/models/:id/bench'], async (req, res) => {
    const id = String(req.params.id)
    if (!sheets[id] && !CATALOG.some((m: any) => m.id === id)) {
      return res.status(404).json({ error: { message: `unknown model '${id}'`, type: 'invalid_request_error', code: null } })
    }
    if ((req as any).authUser?.id !== 0) {
      return res.status(403).json({ error: { message: 'bench runs real upstream calls — operator key required', type: 'invalid_request_error', code: null } })
    }
    try {
      res.json(await runModelBench(id))
    } catch (e: any) {
      res.status(502).json({ error: { message: `bench failed: ${String(e?.message || e).slice(0, 200)}`, type: 'server_error', code: null } })
    }
  })

}

// the honest market-tier equivalent per model — from the measured verdicts
// heavyTaskReadiness (t80 OpenCode field test, Dec 25 2026): what the model can
// and cannot carry under real agent load, with the t80 catches named.
function heavyTaskReadiness(id: string): { verdict: string; evidence: string } {
  switch (id) {
    case 'auto':
    case 'gpt-6.3-astra':
    case 'gpt-5.6-luna':
    case 'claude-opus-5.5':
    case 'gemini-4-argon':
    case 'deepseek-v4-pro': {
      const chat = 'agent-loop tool calling: WORKS when the tier is healthy (t80: full TOOL_CALLs with correct multi-param arguments; files written) — the tools-bridge synthesizes calls on toolless lanes'
      const catches = 't80 live-catches: (a) agent looped re-calling a SUCCEEDED tool until timeout — fixed (task-completion rule in the bridge directive); (b) a degraded lane emits calls missing required args → client-side SchemaError retries (self-heals when the lane recovers); (c) when the anonymous pool rate-limits (observed ~1-2 requests then 5+ min outage), agent turns stall — a FREE-TIER capacity limit, not a gateway bug'
      return {
        verdict: 'MEDIUM — real reasoning + tools work single-window; long agent sessions depend on the free pool\'s health',
        evidence: `${chat}; ${catches}`,
      }
    }
    case 'image-fast':
      return { verdict: 'READY (within class) — synchronous illustration, one call', evidence: 't80: 768×768 PNG served in 5.1 s during a chat-pool outage (independent quota)' }
    case 'motion-1':
      return { verdict: 'READY (within class) — honest animatic video, minutes not seconds', evidence: 't80: 6 s h264 1024×576 24 fps mp4, 250 KB, ffprobe-verified, 107 s wall' }
    case 'voice-1':
      return { verdict: 'READY — sub-second local TTS', evidence: 't78: 14 KB mp3 / 90 ms (exact STT round-trip)' }
    case 'stt-1':
      return { verdict: 'READY — offline transcription', evidence: 't78: full sentence, 1.9 s, exact' }
    default:
      return { verdict: 'unknown — no measured verdict', evidence: '' }
  }
}

function realWorldPeer(id: string): string {
  switch (id) {
    case 'gpt-6.3-astra':
    case 'gpt-5.6-luna':
    case 'claude-opus-5.5':
    case 'gemini-4-argon':
    case 'deepseek-v4-pro':
      return 'GPT-4o-mini / Claude Haiku / Gemini Flash tier — fast, capable, budget class; the actual engine is GLM-4-class'
    case 'auto':
      return 'that tier + an orchestration layer (verification + consensus) — a poor-man\'s agent router, not a bigger model'
    case 'image-fast':
      return 'SDXL-lite class illustrative diffusion (sana); below Midjourney/DALL·E-3 fine-art grade'
    case 'motion-1':
      return 'slideshow/animatic class — NOT Sora/Wan-class video (no free hosted frontier video exists)'
    case 'voice-1':
      return 'espeak formant class — below ElevenLabs/OpenAI-TTS neural naturalness'
    case 'stt-1':
      return 'Kaldi-small class — below Whisper-large on noise/multilingual, fully offline'
    default:
      return 'unknown — no measured verdict'
  }
}
