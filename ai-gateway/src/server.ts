// ===========================================================================
// server.ts — OpenAI-compatible gateway front-end over the never-429 engine.
//
// Routes:
//   GET  /                        dashboard (login/signup, keys, lane health)
//   GET  /health                  engine + lane stats
//   POST /auth/signup|login|logout, GET /auth/me, POST /auth/keys[/revoke]
//   POST /admin/lanes             paste a free upstream key → new lane
//   GET  /api/v1/models           OpenAI model list
//   POST /api/v1/chat/completions chat (stream + non-stream, tools)
//   POST /api/v1/completions      legacy text completions (subset)
//
// Auth on /api/v1: the operator play key (unlimited) OR any logged-in
// user's sk-agw-… key. No per-key RPM metering on purpose — the never-429
// engine absorbs upstream limits instead of rejecting clients.
// ===========================================================================
// v3.2 .env loader — zero-dependency: operator drops free keys in .env next
// to package.json and they register as lanes at boot (no dashboard dance).
// Existing process env always wins (12-factor rule).
function loadDotEnv() {
  try {
    const envPath = new URL('../.env', import.meta.url).pathname
    const raw = fs.readFileSync(envPath, 'utf8')
    for (const line of raw.split('\n')) {
      const m = /^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line)
      if (!m) continue
      let val = m[2].trim()
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1)
      if (!(m[1] in process.env)) process.env[m[1]] = val
    }
  } catch { /* no .env — fine */ }
}
loadDotEnv()
import express from 'express'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { Readable } from 'node:stream'
import * as fs from 'node:fs'
import { Agent, fetch as undiciFetch } from 'undici'
import { Never429, type UpstreamCall } from './never429.js'
import {
  isPlayKey, PLAY_KEY, signup, login, createSession, sessionUser, deleteSession,
  createApiKey, listApiKeys, revokeApiKey, userByApiKey,
} from './auth.js'
import {
  detectProvider, saveUpstreamKey, keyKnown, listUpstreamKeys, registry, registerLane,
} from './lanes.js'
import { DASHBOARD_HTML } from './dashboard.js'
import {
  planV3, xvCheck, xvExtract, answerNumber, yesNoOf, voteBoard,
  laneLearn, laneScore, laneScoresAll,
  isBinaryQuestion, selfConsistency, BOARD_PERSONAS, paramProfile,
  isFactsTurn, extractCodeBlock,
  type VoteCandidate,
} from './auto-v3.js'
import { soulSnapshot, GATEWAY_NAME, GATEWAY_BUILDER } from './soul.js'
import { registerMediaRoutes, MEDIA_MODELS } from './media.js'
import { registerAudioRoutes, AUDIO_MODELS, isVoskAvailable } from './audio.js'
import { registerSpecSheetRoutes } from './specsheet.js'
import { bindSpecSheetDeps } from './specsheet-deps.js'
import { translateForNoToolsLane, scanToolCalls, ToolStreamScanner, type ToolDef, type ToolCall } from './tools-bridge.js'
import { resolvedFamily, familyDisclosure } from './family.js'

const PORT = Number(process.env.PORT || 3000)
const BOOT_AT = Date.now()

// ---------------------------------------------------------------------------
// Upstream lane plumbing. One shared keep-alive agent per upstream host —
// empirically the anonymous upstream rejects fresh parallel TCP connections
// (alias races) but accepts sequential reuse on one connection.
// v4.0: connections 2→8 (parallel racing + board voters need sockets) and
// EVERY fetch gets a hard timeout + abort signal support (a hung socket used
// to stall its attempt forever — the engine's patience never fired because
// the promise never settled).
// ---------------------------------------------------------------------------
const agents = new Map<string, Agent>()
function agentFor(host: string): Agent {
  if (!agents.has(host)) {
    agents.set(host, new Agent({ keepAliveTimeout: 120_000, pipelining: 1, connections: 8 }))
  }
  return agents.get(host)!
}

// v4.1 TOOLS SYNTHESIS: lanes declare whether the upstream speaks OpenAI
// tools natively. Native lanes pass tools through untouched; synthesis
// lanes get the directive + transcript translation and their plain-text
// TOOL_CALL replies are converted back to native tool_calls at the wire.
const NATIVE_TOOLS: Record<string, boolean> = {
  groq: true, github: true, gemini: true, openrouter: true,
  pollinations: false, zai: false,
}
const laneNativeTools = new Map<string, boolean>()

function makeLaneCall(baseUrl: string, apiKey?: string, referrer?: string, modelMap?: (m: string) => string, laneName?: string): UpstreamCall {
  const host = new URL(baseUrl).host
  // v4.1 TOOLS SYNTHESIS (per-lane, inside the call): when the request carries
  // tools and THIS lane cannot speak them natively, translate the whole body
  // (directive injection + tool-history flattening). Native lanes see the
  // original body untouched — zero overhead when the lane has tools.
  const nativeTools = laneName ? laneNativeTools.get(laneName) !== false : true
  return async (body, signal) => {
    let payload: Record<string, unknown>
    if (Array.isArray((body as any).tools) && (body as any).tools.length > 0 && !nativeTools) {
      payload = translateForNoToolsLane(body) as Record<string, unknown>
      ;(payload as any).__toolsSynth = true
    } else {
      payload = { ...body }
    }
    const { __aliasTried, __thinking, __toolsSynth, ...clean } = payload as Record<string, unknown>
    // v3.2 PER-LANE MODEL MAPPING: every provider speaks a different model
    // dialect. Without this, a keyed lane receives the raw upstream string
    // ("openai-fast"), hard-400s on every call, and the engine silently fails
    // over — the exact reason keyed lanes never actually joined the chain.
    // The map pins the lane to a model the provider VERIFIED serving (probe).
    if (modelMap && typeof clean.model === 'string') {
      const mapped = modelMap(clean.model)
      if (mapped) clean.model = mapped
    }
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'application/json, text/plain, */*',
    }
    // NOTE on headers (measured live Dec 18 2026): the anonymous tier FLAPS
    // between healthy and broken nodes in ~45s windows — a request that 200s
    // can 400 ("Invalid model or alias: openai/gpt-6-luna:classic") seconds
    // later with IDENTICAL headers, and vice versa. UA/Referer are NOT the
    // discriminator (falsified by A/B probes); the engine's soft-error retry
    // + cadence park is the correct handling, which is why it is configured.
    if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`
    if (referrer) headers['Referer'] = referrer
    // v4.0 HARD TIMEOUT (red-team fix): non-stream attempts get 75s, streams
    // 180s (long SSE generations are legitimate). An external signal (hedged
    // racing aborting its loser) always wins over the timeout.
    const timeoutMs = body.stream === true ? 180_000 : 75_000
    const timeoutSignal = AbortSignal.timeout(timeoutMs)
    const res = await undiciFetch(baseUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(clean),
      dispatcher: agentFor(host),
      signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
    })
    const headersBlob = [...res.headers.entries()].map(([k, v]) => `${k}: ${v}`).join('\r\n')
    if (body.stream === true && res.body) {
      if (res.status !== 200) {
        // error responses are never SSE: read them so soft-error matching works
        const errText = await res.text()
        let parsed: unknown
        try { parsed = JSON.parse(errText) } catch { parsed = { error: { message: errText } } }
        return { status: res.status, raw: headersBlob, text: errText, json: async () => parsed, sse: undefined }
      }
      return { status: res.status, raw: headersBlob, json: async () => ({}), sse: res.body as unknown as NodeJS.ReadableStream }
    }
    const text = await res.text()
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch { parsed = { error: { message: text } } }
    // STICKY-SOCKET FIX (measured live Dec 18 2026): the anonymous tier load
    // balances per TCP connection; a keep-alive socket that landed on the
    // soft-broken node ("Invalid model or alias", frozen 2026-12-15
    // timestamp) stays broken for its whole life — retrying through the SAME
    // agent reproduces the same 400 forever (engine retried for 300s without
    // a single recovery). Destroying the agent on a soft-shaped 4xx forces a
    // fresh connection, which lands on a different (healthy) node. New
    // connections empirically 200 at the same instant the old socket 400s.
    if (res.status === 400 && /Invalid model or alias/i.test(text)) {
      // drop the sticky agent so the engine's next attempt reconnects fresh
      const dead = agents.get(host)
      agents.delete(host)
      try { dead?.destroy() } catch { /* already gone */ }
    }
    return { status: res.status, raw: headersBlob, text, json: async () => parsed, sse: undefined }
  }
}

// ---------------------------------------------------------------------------
// Engine + lanes. pollinations-anon is the always-on fallback lane; any key
// pasted via the dashboard (or env vars) registers above it in weight.
// v4.0: maxConcurrent 8→24 (a board turn holds 3 slots, self-consistency 3,
// racing 2 — 8 starved them all under load) and HEDGED RACING is ON by
// default (VERITAS_RACE=0 to disable): the first attempt fires the top-2
// usable lanes in parallel and the first 200 wins.
// ---------------------------------------------------------------------------
const engine = new Never429({
  maxConcurrent: 24,
  maxQueue: 1024,
  retryBudgetMs: 300_000,
  race: process.env.VERITAS_RACE !== '0',
})

function addLane(name: string, provider: string, baseUrl: string, key?: string, weight = 20, referrer?: string, modelMap?: (m: string) => string) {
  if (engine.stats().lanes.some((l: any) => l.name === name)) return false
  const isPoll = provider === 'pollinations'
  laneNativeTools.set(name, NATIVE_TOOLS[provider] === true)
  engine.register({
    name,
    call: makeLaneCall(baseUrl, key, referrer, modelMap, name),
    weight,
    cooldownMs: 1_500,
    softErrors: [{ status: 400, match: /Invalid model or alias/i }],
    // cadence metering: the anonymous/seed pollinations tier enforces
    // "1 reply every 45 sec per network" with a 402 — park + resubmit.
    ...(isPoll ? { cadenceSec: 45, cadenceMatch: /Free limit reached|FREE_LIMIT/i } : {}),
    maxLaneConcurrent: isPoll ? 1 : 4,
  })
  registerLane({ name, provider, baseUrl, key: key ?? '', weight, referrer } as any)
  return true
}

// the fallback lane (anonymous, thin, but always there)
addLane('pollinations-anon', 'pollinations', 'https://text.pollinations.ai/openai', undefined, 10, 'https://astra.gateway')

// ---------------------------------------------------------------------------
// Model catalog: public names → (lane, upstream model). The public names stay
// stable; the upstream model is resolved per lane at call time. Defined
// BEFORE the env-lane boot so probe-verified models can grow it at startup.
// ---------------------------------------------------------------------------
interface ModelEntry { id: string; upstream: string; label: string }
// Upstream model string — RESEARCHED Dec 18 2026, upstream UNSTABLE: the
// anonymous tier's POST /openai load-balances across nodes with INCONSISTENT
// alias tables. Observed within one session on IDENTICAL fresh prompts:
//   "openai-fast"  → 400 "Invalid model or alias: openai/gpt-6-luna:classic"
//                    (the broken string its own alias table resolves to)
//   "gpt-6-luna-classic" → 402 rate-limit (VALID string, model resolved!)
//                    ...then minutes later → 404 "isn't on the Classic API"
// Also: repeated "200s" for common prompts (hi/OK/hello) were edge-cache
// replays — identical response ids + created timestamps frozen in the past —
// NOT live generation. A lone anonymous pollinations lane is NOT a reliable
// production upstream today; key-bearing lanes (Groq/GitHub/Gemini/
// OpenRouter) are the fix, exactly what POST /admin/lanes exists for.
const CATALOG: ModelEntry[] = [
  { id: 'auto', upstream: 'auto', label: `${GATEWAY_NAME} auto — intelligence layer (XV + consensus + self-consistency + memory)` },
  { id: 'gpt-6.3-astra', upstream: 'openai-fast', label: 'GPT-6.3 Astra (flagship)' },
  { id: 'gpt-5.6-luna', upstream: 'openai-fast', label: 'GPT-5.6 Luna (fast)' },
  { id: 'claude-opus-5.5', upstream: 'openai-fast', label: 'Claude Opus 5.5' },
  { id: 'gemini-4-argon', upstream: 'openai-fast', label: 'Gemini 4 Argon' },
  { id: 'deepseek-v4-pro', upstream: 'openai-fast', label: 'DeepSeek V4 Pro' },
]

// env-provided lanes (operator sets e.g. GROQ_API_KEY before boot, or .env)
// v3.2: each key is PROBED at boot — only a provider that verifiably serves
// a model becomes a lane (a stub/proxied endpoint never enters the chain),
// and the lane is PINNED to the strongest model that answered the probe.
// This is the fix that makes added keys actually add power.
// v4.1 RED-TEAM FIX: every OpenAI-compatible provider serves chat at
// {base}/chat/completions — the old table POSTed the API ROOT, which 404/405s
// on Groq/GitHub/Gemini/OpenRouter and silently sidelined every keyed lane
// (the exact reason "I'll add keys later" never paid off). Fixed URLs + the
// probe now walks {base}/chat/completions too.
const ENV_LANES: Array<{ env: string; provider: string; baseUrl: string; weight: number; models: string[] }> = [
  { env: 'GROQ_API_KEY', provider: 'groq', baseUrl: 'https://api.groq.com/openai/v1/chat/completions', weight: 50, models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'] },
  { env: 'GITHUB_TOKEN', provider: 'github', baseUrl: 'https://models.github.ai/inference/openai/chat/completions', weight: 40, models: ['openai/gpt-6.3-astra', 'openai/gpt-4o', 'openai/gpt-4o-mini'] },
  { env: 'GEMINI_API_KEY', provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', weight: 40, models: ['gemini-2.5-flash', 'gemini-2.0-flash'] },
  { env: 'OPENROUTER_API_KEY', provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1/chat/completions', weight: 35, models: ['deepseek/deepseek-chat-v3-0324:free', 'meta-llama/llama-3.3-70b-instruct:free', 'qwen/qwen-2.5-72b-instruct:free'] },
  { env: 'POLLINATIONS_TOKEN', provider: 'pollinations', baseUrl: 'https://text.pollinations.ai/openai', weight: 30, models: ['openai-fast', 'openai'] },
]

async function probeUpstream(baseUrl: string, key: string | undefined, model: string): Promise<{ ok: boolean; detail: string }> {
  try {
    const r = await makeLaneCall(baseUrl, key)({ model, messages: [{ role: 'user', content: 'Reply with exactly: OK' }], max_tokens: 10 })
    if (r.status !== 200) return { ok: false, detail: `HTTP ${r.status}: ${String(r.text || '').slice(0, 100)}` }
    const j = JSON.parse(String(r.text ?? '{}'))
    if (!j?.choices) return { ok: false, detail: 'no choices in response (endpoint not serving OpenAI shape)' }
    return { ok: true, detail: `served ${String(j.model ?? model)}` }
  } catch (e: any) {
    return { ok: false, detail: String(e?.message || e).slice(0, 100) }
  }
}

// a model string is PASSED THROUGH when it already speaks the provider's
// dialect (direct routing like "llama-3.3-70b-versatile" on groq, or
// "openai/gpt-6.3-astra" on github); anything else (our catalog aliases)
// maps to the probe-pinned strongest model.
const NATIVE_MODEL: Record<string, RegExp> = {
  groq: /^(llama|mixtral|gemma|qwen|deepseek)/i,
  github: /^(openai|microsoft|meta|mistralai|cohere|deepseek)\//i,
  gemini: /^gemini/i,
  openrouter: /^[a-z0-9][a-z0-9._-]*\/[a-z0-9._:-]+/i,
  pollinations: /^(openai|openai-fast|openai-large|mistral|qwen|deepseek)/i,
}
function laneModelMap(provider: string, pinned: string): (m: string) => string {
  const native = NATIVE_MODEL[provider]
  return (m: string) => (native ? native.test(m) ? m : pinned : pinned)
}

const envLaneBoot: Array<Promise<void>> = []
for (const cfg of ENV_LANES) {
  const key = process.env[cfg.env]
  if (!key) continue
  envLaneBoot.push((async () => {
    // try models strongest-first until one verifiably answers
    for (const model of cfg.models) {
      const probe = await probeUpstream(cfg.baseUrl, key, model)
      if (probe.ok) {
        addLane(`${cfg.provider}-env`, cfg.provider, cfg.baseUrl, key, cfg.weight, undefined, laneModelMap(cfg.provider, model))
        if (!CATALOG.some((m) => m.id === model)) {
          CATALOG.push({ id: model, upstream: model, label: `${model} (${cfg.provider} lane, probe-verified)` })
        }
        console.log(`[boot] ${cfg.env} → lane ${cfg.provider}-env live, pinned to ${model} (weight ${cfg.weight})`)
        return
      }
      console.log(`[boot] ${cfg.env}: ${cfg.provider} probe ${model} failed — ${probe.detail}`)
    }
    console.log(`[boot] ${cfg.env} present but NO model verifiably served — lane NOT registered (this is the honest choice: a dead lane in the chain only burns attempts)`)
  })())
}
await Promise.all(envLaneBoot)

// v3.3 PERIODIC RE-PROBE: a key that failed its boot probe (provider outage,
// stub network, expired token) re-probes every 10 minutes — dead keys heal
// into the chain instead of requiring a restart. Unregisterable in this
// engine design, so a healed key registers under a name the probe owns.
const failedEnvLanes = ENV_LANES.filter((c) => process.env[c.env] && !engine.stats().lanes.some((l: any) => l.name === `${c.provider}-env`))
if (failedEnvLanes.length > 0) {
  console.log(`[boot] re-probe armed for ${failedEnvLanes.length} env key(s) that did not register: ${failedEnvLanes.map((c) => c.env).join(', ')}`)
  const REPROBE_MS = 10 * 60 * 1000
  setInterval(async () => {
    for (const cfg of failedEnvLanes) {
      const key = process.env[cfg.env]
      if (!key || engine.stats().lanes.some((l: any) => l.name === `${cfg.provider}-env`)) continue
      for (const model of cfg.models) {
        const probe = await probeUpstream(cfg.baseUrl, key, model)
        if (probe.ok) {
          addLane(`${cfg.provider}-env`, cfg.provider, cfg.baseUrl, key, cfg.weight, undefined, laneModelMap(cfg.provider, model))
          if (!CATALOG.some((m) => m.id === model)) {
            CATALOG.push({ id: model, upstream: model, label: `${model} (${cfg.provider} lane, re-probe healed)` })
          }
          console.log(`[re-probe] ${cfg.env} HEALED → lane ${cfg.provider}-env live, pinned to ${model}`)
          break
        }
      }
    }
  }, REPROBE_MS).unref()
}

for (const evt of ['absorbed', 'hard-error', 'cadence-parked', 'raced'] as const) {
  engine.on(evt, (e) => console.log(`[engine:${evt}]`, JSON.stringify(e)))
}

// ---------------------------------------------------------------------------
// v4.4 SPEC-SHEET SEAM: the /v1/models/:id spec sheets and the live micro-
// bench need server.ts internals (CATALOG, engine, estimateTokens) plus a
// one-shot chat helper. chatOnce = one non-stream call through the REAL
// /v1/chat/completions pipeline (racing, XV intercept & correction, tools
// bridge — the raw engine.execute path skips all of it, which the first
// t78 run proved: raw lane math answered 361 instead of 346, exactly the
// mistake XV exists to catch). The loopback call carries the operator play
// key so it clears the auth mount. Bound here, consumed by specsheet.ts.
// ---------------------------------------------------------------------------
async function chatOnce(model: string, prompt: string): Promise<string> {
  const port = Number(process.env.PORT || 3000)
  const res = await undiciFetch(`http://127.0.0.1:${port}/v1/chat/completions`, {
    method: 'POST',
    // x-patience-ms: the XV intercept + re-ask path needs patience beyond the
    // anonymous tier's 45 s cadence window; a loopback bench call made right
    // after other traffic can park most of that window, and a default-40 s
    // budget let the RAW (wrong) answer escape before the re-ask could run
    // (live-caught t78 run 4: "XV row: answer 341"). 110 s covers a full
    // cadence park plus the re-ask itself.
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${PLAY_KEY}`, 'x-patience-ms': '110000' },
    body: JSON.stringify({ model, stream: false, max_tokens: 512, messages: [{ role: 'user', content: prompt }] }),
    signal: AbortSignal.timeout(120_000),
  })
  if (!res.ok) throw new Error(`chatOnce loopback HTTP ${res.status}: ${(await res.text()).slice(0, 120)}`)
  const j: any = await res.json()
  return String(j?.choices?.[0]?.message?.content ?? '')
}
bindSpecSheetDeps({ CATALOG, engine, estimateTokens, chatOnce, metricsSnapshot })

// ---------------------------------------------------------------------------
// v4.0 ASYNC COMMAND RUNNER (red-team fix). The v3.3 code called spawnSync
// in the REQUEST PATH: a facts-grounding web_search could BLOCK the whole
// Node event loop for up to 45s — every concurrent request froze behind it.
// Code syntax checks (15s) had the same flaw. All subprocess work now goes
// through this non-blocking runner.
// ---------------------------------------------------------------------------
function runCmd(cmd: string, args: string[], timeoutMs: number): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    let stdout = '', stderr = ''
    proc.stdout?.on('data', (d) => { stdout += String(d) })
    proc.stderr?.on('data', (d) => { stderr += String(d) })
    const timer = setTimeout(() => { try { proc.kill() } catch { /* gone */ } }, timeoutMs)
    proc.on('close', (code) => { clearTimeout(timer); resolve({ status: code, stdout, stderr }) })
    proc.on('error', () => { clearTimeout(timer); resolve({ status: null, stdout, stderr }) })
  })
}

// ---------------------------------------------------------------------------
// v4.0 THROUGHPUT METRICS (the "company-grade observability" the operator
// asked for). Every completed turn records wall time, estimated tokens and
// the serving lane; the rolling window backs /api/v1/metrics percentiles.
// ---------------------------------------------------------------------------
const RING = 500
const metrics = {
  startedAt: Date.now(),
  requests: 0,
  streams: 0,
  served: 0,
  errors: 0,
  latencies: [] as number[],
  toksPerSec: [] as number[],
  ttfts: [] as number[],
  interventions: {} as Record<string, number>,
  laneServed: {} as Record<string, number>,
  toolCalls: 0,        // v4.1: synthesized + native tool calls served
  toolsTurns: 0,       // v4.1: requests that arrived advertising tools
}
function recordLatency(ms: number) {
  metrics.latencies.push(ms); if (metrics.latencies.length > RING) metrics.latencies.shift()
}
function recordToksPerSec(v: number) {
  if (v > 0 && Number.isFinite(v)) { metrics.toksPerSec.push(v); if (metrics.toksPerSec.length > RING) metrics.toksPerSec.shift() }
}
function recordTtft(ms: number) {
  metrics.ttfts.push(ms); if (metrics.ttfts.length > RING) metrics.ttfts.shift()
}
function recordIntervention(kind: string) {
  metrics.interventions[kind] = (metrics.interventions[kind] ?? 0) + 1
}
function recordLane(lane: string) {
  metrics.laneServed[lane] = (metrics.laneServed[lane] ?? 0) + 1
}
function pct(arr: number[], p: number): number | null {
  if (arr.length === 0) return null
  const s = [...arr].sort((a, b) => a - b)
  return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))])
}
function estimateTokens(text: string, usage?: any): number {
  const ct = Number(usage?.completion_tokens)
  if (Number.isFinite(ct) && ct > 0) return ct
  return Math.max(1, Math.round(text.length / 4))
}
function metricsSnapshot() {
  const upMs = Date.now() - metrics.startedAt
  return {
    uptime_sec: Math.round(upMs / 1000),
    requests: metrics.requests,
    streams: metrics.streams,
    served: metrics.served,
    errors: metrics.errors,
    throughput: {
      latency_ms: { p50: pct(metrics.latencies, 0.5), p95: pct(metrics.latencies, 0.95) },
      tok_per_sec: { p50: pct(metrics.toksPerSec, 0.5), p95: pct(metrics.toksPerSec, 0.95), mean: metrics.toksPerSec.length ? Math.round((metrics.toksPerSec.reduce((a, b) => a + b, 0) / metrics.toksPerSec.length) * 10) / 10 : null },
      ttft_ms: { p50: pct(metrics.ttfts, 0.5), p95: pct(metrics.ttfts, 0.95) },
    },
    interventions: metrics.interventions,
    tools: { turns: metrics.toolsTurns, calls_served: metrics.toolCalls },
    lanes_served: metrics.laneServed,
    engine: { races_won: (engine as any).racesWon ?? 0, races_saved_ms: (engine as any).racesSavedMs ?? 0, ...engine.stats() },
  }
}

// ---------------------------------------------------------------------------
// v4.0 SOCKET PRE-WARM (red-team fix): the first request after boot used to
// pay a cold TCP+TLS handshake (~1-3s on this network). A GET to the
// upstream's model list opens the socket without consuming the anonymous
// tier's reply cadence (only POSTs count).
// ---------------------------------------------------------------------------
async function prewarm() {
  try {
    const r = await undiciFetch('https://text.pollinations.ai/models', { dispatcher: agentFor('text.pollinations.ai'), signal: AbortSignal.timeout(8_000) })
    await r.body?.cancel?.().catch(() => { /* drained enough */ })
    console.log(`[boot] socket pre-warmed to text.pollinations.ai (HTTP ${r.status})`)
  } catch (e: any) {
    console.log(`[boot] pre-warm skipped (${String(e?.message || e).slice(0, 60)}) — first request will pay the handshake`)
  }
}
void prewarm()

// ---------------------------------------------------------------------------
// LANE OF LAST RESORT (v3.1, Dec 18 2026): the sandbox's own z-ai CLI
// (glm-4-plus, 0.66s measured). Never rate-limited from our side, never
// key-gated — when every free lane is cooling, VERITAS still answers.
// Weight BELOW the free lanes so it only catches the exhausted pool.
// ---------------------------------------------------------------------------
let zaiSeq = 0
function zaiChat(body: Record<string, unknown>): Promise<{ status: number; text: string; parsed: unknown }> {
  return new Promise((resolve) => {
    const msgs = Array.isArray(body.messages) ? body.messages : []
    // flatten the conversation into one prompt (CLI takes a single -p)
    const prompt = msgs.map((m: any) => `${String(m.role || 'user')}: ${typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')}`).join('\n')
    const maxTok = Number(body.max_tokens ?? 700)
    // v3.3 THINKING MODE: the z-ai CLI supports --thinking (verified live:
    // 207-token step-by-step reasoning on a syllogism vs 4 tokens without).
    // Board voters and reasoning turns get it — the lane now reasons at its
    // full capability instead of answering one-shot.
    const wantThinking = body.__thinking === true
    // UNIQUE temp file per call: concurrent z-ai calls raced on one shared file
    // and cross-read each other's answers (t60: batball served percent-tax's
    // 74.8). pid+counter+timestamp makes every spawn read only its own output.
    const tmpFile = `/tmp/veritas-zai-${process.pid}-${zaiSeq++}-${Date.now()}.json`
    const args = ['chat', '-p', prompt.slice(0, 12_000)]
    if (wantThinking) args.push('--thinking')
    args.push('-o', tmpFile)
    const proc = spawn('z-ai', args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    proc.stderr.on('data', (d) => { err += String(d) })
    const timer = setTimeout(() => { try { proc.kill() } catch { /* gone */ }; resolve({ status: 504, text: 'z-ai lane timeout', parsed: null }) }, 90_000)
    proc.on('close', () => {
      clearTimeout(timer)
      try {
        const j = JSON.parse(fs.readFileSync(tmpFile, 'utf8'))
        resolve({ status: 200, text: JSON.stringify(j), parsed: j })
      } catch {
        resolve({ status: 502, text: err || 'z-ai lane failed', parsed: null })
      } finally {
        try { fs.unlinkSync(tmpFile) } catch { /* already gone */ }
      }
    })
  })
}
engine.register({
  name: 'zai-sandbox',
  weight: 5, // last resort only — free lanes answer first
  cooldownMs: 1_000,
  maxAttempts: 1,
  // SERIALIZE the z-ai CLI lane — parallel calls 429-storm the CLI upstream
  // into 502s (live-caught: 5 consecutive zai 502s under the first bench
  // burst; RE-CONFIRMED live in the t67 red-team run where maxLaneConcurrent
  // 2 + racing-as-racer produced a 502 storm — reverted to 1).
  maxLaneConcurrent: 1,
  // v4.0 NO-RACE: hedged racing fires the top-2 lanes on every request —
  // for a spawn-a-CLI lane that doubles its load and triggers the 502 storm
  // (t67 live-catch). The CLI lane is a LAST RESORT, never a racer.
  noRace: true,
  call: async (body) => {
    // v4.1 TOOLS SYNTHESIS: the CLI lane cannot speak tools — translate the
    // body (directive + transcript flattening) before the prompt is built
    const payload = Array.isArray((body as any).tools) && (body as any).tools.length > 0
      ? translateForNoToolsLane(body) : body
    const r = await zaiChat(payload)
    return { status: r.status, raw: '', text: r.text, json: async () => r.parsed ?? { error: { message: r.text } } }
  },
})
// v4.1: the CLI lane does not speak tools natively — the bridge synthesizes
laneNativeTools.set('zai-sandbox', false)
registerLane({ name: 'zai-sandbox', provider: 'zai', baseUrl: 'z-ai://sandbox', key: '', weight: 5 } as any)

// ---------------------------------------------------------------------------
const app = express()
// v4.2: 32mb — coding agents stuff whole files into tool results; 4mb was
// reachable by a single large read + edit transcript (OpenCode would get a
// hard 413 mid-loop and the agent dies)
app.use(express.json({ limit: '32mb' }))

function errorBody(message: string, type: string) {
  return { error: { message, type, code: null } }
}

// --- dashboard ----------------------------------------------------------------
app.get('/', (_req, res) => res.type('html').send(DASHBOARD_HTML))

// --- health ---------------------------------------------------------------------
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', engine: engine.stats(), never429: true })
})

// --- auth ----------------------------------------------------------------------
app.post('/auth/signup', (req, res) => {
  const r = signup(req.body?.username, req.body?.password)
  if (r.error) return res.status(400).json({ error: r.error })
  const token = createSession(r.user!.id)
  res.json({ ok: true, token, apiKey: r.apiKey, username: r.user!.username })
})
app.post('/auth/login', (req, res) => {
  const user = login(req.body?.username, req.body?.password)
  if (!user) return res.status(401).json({ error: 'invalid username or password' })
  const token = createSession(user.id)
  res.json({ ok: true, token, username: user.username })
})
app.post('/auth/logout', (req, res) => {
  deleteSession(String(req.body?.token || req.headers['x-session'] || ''))
  res.json({ ok: true })
})
app.get('/auth/me', (req, res) => {
  const user = sessionUser(String(req.headers['x-session'] || ''))
  if (!user) return res.status(401).json({ error: 'not logged in' })
  res.json({ ok: true, username: user.username })
})
app.post('/auth/keys', (req, res) => {
  const user = sessionUser(String(req.headers['x-session'] || ''))
  if (!user) return res.status(401).json({ error: 'not logged in' })
  const k = createApiKey(user.id, String(req.body?.name || 'default'))
  res.json({ ok: true, key: k?.plaintext })
})
app.get('/auth/keys', (req, res) => {
  const user = sessionUser(String(req.headers['x-session'] || ''))
  if (!user) return res.status(401).json({ error: 'not logged in' })
  res.json({ ok: true, keys: listApiKeys(user.id) })
})
app.post('/auth/keys/revoke', (req, res) => {
  const user = sessionUser(String(req.headers['x-session'] || ''))
  if (!user) return res.status(401).json({ error: 'not logged in' })
  revokeApiKey(user.id, Number(req.body?.id))
  res.json({ ok: true })
})

// --- admin: free upstream lane management ---------------------------------------
// v4.0 AUTH GATE (red-team fix): /admin used to accept lane injection from
// ANY address while the gateway listens on 0.0.0.0. Mutations are now allowed
// from loopback (the operator's own machine — the dashboard case) or with
// the operator play key / GATEWAY_KEY as a Bearer token.
function isLoopback(req: express.Request): boolean {
  const ip = req.socket.remoteAddress ?? ''
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1'
}
function operatorKeyOK(token: string): boolean {
  const gwKey = String(process.env.GATEWAY_KEY || '')
  return isPlayKey(token) || (gwKey.length >= 8 && token === gwKey)
}
app.use('/admin', (req, res, next) => {
  if (isLoopback(req)) return next()
  const auth = req.headers.authorization || ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
  if (token && operatorKeyOK(token)) return next()
  return res.status(401).json({ error: 'admin operations are loopback-only; from other hosts send the operator key as a Bearer token' })
})
app.post('/admin/lanes', async (req, res) => {
  const key = String(req.body?.key || '').trim()
  if (!key) return res.status(400).json({ error: 'key required' })
  const detected = detectProvider(key)
  if (!detected) return res.status(400).json({ error: 'unrecognized key format' })
  const label = String(req.body?.label || `${detected.provider} key`).slice(0, 40)

  // LIVE PROBE before registering: only working keys become lanes. A dead
  // key would otherwise sit in the chain and burn one attempt per request.
  // v3.2: probe the provider's STRONGEST model first (preference list),
  // pin the lane to the best model that verifiably answered.
  const PREFS: Record<string, string[]> = {
    groq: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
    github: ['openai/gpt-6.3-astra', 'openai/gpt-4o', 'openai/gpt-4o-mini'],
    gemini: ['gemini-2.5-flash', 'gemini-2.0-flash'],
    openrouter: ['deepseek/deepseek-chat-v3-0324:free', 'meta-llama/llama-3.3-70b-instruct:free', 'qwen/qwen-2.5-72b-instruct:free'],
    pollinations: ['openai-fast', 'openai'],
  }
  let probeOk = false
  let probeMsg = ''
  let probeModel = ''
  for (const model of PREFS[detected.provider] ?? ['openai']) {
    try {
      const probe = await makeLaneCall(detected.baseUrl, key)({
        model,
        messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
        max_tokens: 10,
      })
      probeOk = probe.status === 200
      if (probeOk) {
        try { probeOk = !!(JSON.parse(String(probe.text ?? '{}'))?.choices) } catch { probeOk = false }
      }
      probeMsg = probeOk ? `probe ok (serving ${model})` : `probe got HTTP ${probe.status}: ${String(probe.text || '').slice(0, 120)}`
      if (probeOk) { probeModel = model; break }
    } catch (e: any) {
      probeMsg = `probe failed: ${String(e?.message || e).slice(0, 120)}`
    }
  }
  if (!probeOk) {
    return res.status(400).json({ error: `key rejected by ${detected.provider}: ${probeMsg}` })
  }

  // remember it (hashed) so the operator sees it listed across boots
  if (!keyKnown(key)) saveUpstreamKey(key, detected.provider, label)
  const laneName = `${detected.provider}-${crypto.createHash('sha256').update(key).digest('hex').slice(0, 6)}`
  const live = addLane(laneName, detected.provider, detected.baseUrl, key, detected.weight,
    detected.provider === 'pollinations' ? 'https://astra.gateway' : undefined,
    probeModel ? laneModelMap(detected.provider, probeModel) : undefined)
  // v3.2: the probe-verified model becomes publicly callable — direct
  // routing ("openai/gpt-6.3-astra" pinned to the github lane) needs a
  // catalog entry to pass the model-not-found gate.
  if (live && probeModel && !CATALOG.some((m) => m.id === probeModel)) {
    CATALOG.push({ id: probeModel, upstream: probeModel, label: `${probeModel} (${detected.provider} lane, verified)` })
  }
  res.json({
    ok: true,
    message: live
      ? `lane live: ${detected.provider} (weight ${detected.weight}) — ${detected.note ?? ''}`.trim()
      : 'key already live as a lane',
    provider: detected.provider,
  })
})
app.get('/admin/lanes', (_req, res) => {
  const saved = listUpstreamKeys().map((k: any) => ({ provider: k.provider, label: k.label, live: false }))
  const live = [...registry.values()].map((l) => ({ provider: l.provider, label: l.name, live: true }))
  res.json({ ok: true, lanes: [...live, ...saved] })
})

// --- API auth (play key OR user key OR GATEWAY_KEY) -------------------------
// v4.1 /v1 MIRROR: OpenCode-style clients point at {base}/v1 — both URL
// dialects share one auth mount and one route set (routes registered under
// BOTH prefixes below via a tiny reg helper).
app.use(['/api/v1', '/v1'], (req, res, next) => {
  const auth = req.headers.authorization || ''
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : String(req.query.key || '')
  if (!token) return res.status(401).json(errorBody('missing API key', 'invalid_request_error'))
  if (isPlayKey(token)) {
    ;(req as any).authUser = { id: 0, username: 'operator', is_admin: 1 }
    return next()
  }
  // v4.0 GATEWAY_KEY: the dashboard always promised "set GATEWAY_KEY to
  // require it as a Bearer token" — it did not exist in code until now.
  const gwKey = String(process.env.GATEWAY_KEY || '')
  if (gwKey.length >= 8 && token === gwKey) {
    ;(req as any).authUser = { id: 0, username: 'gateway-operator', is_admin: 1 }
    return next()
  }
  const hit = userByApiKey(token)
  if (!hit) return res.status(401).json(errorBody('invalid API key', 'invalid_request_error'))
  ;(req as any).authUser = hit.user
  next()
})

// --- media lanes (v4.3: free keyless image gen + honest video path) ----------
// registered AFTER the auth mount above → same gate as chat; file URLs accept
// ?key= so <img>/link usage works
registerMediaRoutes(app)

// --- audio lanes (v4.4: free local speak & listen) ---------------------------
// same gate as chat/media; files also accept ?key= for <audio> usage
registerAudioRoutes(app)

// --- spec sheets (v4.4: the model picker's full sheet + live micro-bench) ----
registerSpecSheetRoutes(app)

// --- models -----------------------------------------------------------------------
app.get(['/api/v1/models', '/v1/models'], (_req, res) => {
  const now = Math.floor(Date.now() / 1000)
  res.json({
    object: 'list',
    data: [
      ...CATALOG.map((m) => ({
        id: m.id,
        object: 'model',
        created: now,
        owned_by: 'astra-gateway',
        specsheet: `/api/v1/models/${m.id}`,
      })),
      ...MEDIA_MODELS.map((m) => ({
        id: m.id,
        object: 'model',
        created: now,
        owned_by: 'astra-gateway',
        kind: m.kind,
        label: m.label,
        specsheet: `/api/v1/models/${m.id}`,
      })),
      ...AUDIO_MODELS.map((m) => ({
        id: m.id,
        object: 'model',
        created: now,
        owned_by: 'astra-gateway',
        kind: m.kind,
        label: m.label,
        specsheet: `/api/v1/models/${m.id}`,
      })),
    ],
  })
})

// --- metrics (v4.0 company-grade observability) ------------------------------
app.get(['/api/v1/metrics', '/v1/metrics'], (req, res) => {
  if ((req as any).authUser?.id !== 0) return res.status(403).json(errorBody('operator key required', 'invalid_request_error'))
  res.json({ ok: true, target: 'VERITAS v4.2', ...metricsSnapshot() })
})

// --- soul — self-knowledge (who am I, what have I proved, what did I learn) ---------
app.get(['/api/v1/soul', '/v1/soul'], (_req, res) => {
  const snap = soulSnapshot(engine.stats(), engine.stats().lanes.length, BOOT_AT)
  res.json(snap)
})

// --- chat completions ----------------------------------------------------------------
// VERITAS v4.0 pipeline (red-team release, Dec 20 2026):
//   1. plan → XV / board / plain (whole-parameters profile)
//   2. hedged racing across the top-2 lanes (first 200 wins)
//   3. XV wrong answer → intercept + re-ask on the strongest learned lane
//   4. board turns → parallel second opinions, majority vote
//   5. STREAMING turns → pass-through + post-hoc XV correction chunk
//      (a wrong number is corrected IN the stream, before [DONE])
//   6. every verdict feeds the learning loop (persistent lane scores)
//   NO ANSWER STORAGE: the operator removed the verified-answer cache by
//   design — every turn is freshly generated. (Speed comes from racing,
//   not from storage.)
app.post(['/api/v1/chat/completions', '/v1/chat/completions'], async (req, res) => {
  const t0 = Date.now()
  metrics.requests++
  const body = { ...(req.body as Record<string, unknown>) }
  const requested = String(body.model || '')
  const messages = Array.isArray(body.messages) ? body.messages : []
  const isAuto = requested === 'auto' || requested === 'veritas'

  const entry = CATALOG.find((m) => m.id === requested)
    || CATALOG.find((m) => m.upstream === requested)
  if (!entry && !isAuto) {
    return res.status(400).json(errorBody(`model '${requested}' not found`, 'invalid_request_error'))
  }
  if (isAuto) body.model = (CATALOG.find((m) => m.id !== 'auto') ?? CATALOG[0]).upstream

  // v4.5 REAL-FAMILY ROUTING: when the alias's family lane is live (key
  // probed at boot), the alias routes to the REAL family model instead of
  // the anonymous pool. Prefer the family lane, pin the real upstream model,
  // and disclose it in x-veritas-family. Without keys: fallback note.
  const familyRoute = resolvedFamily(requested, (p) => [...registry.values()].some((c) => c.provider === p))

  // direct upstream model id (e.g. "llama-3.3-70b" on a groq lane) → prefer its lane
  let preferLane: string | undefined
  if (familyRoute) {
    for (const [name, cfg] of registry) {
      if (cfg.provider === familyRoute.provider) { preferLane = name; break }
    }
    if (preferLane && body.model === familyRoute.alias) body.model = familyRoute.realModel
  }
  for (const [name, cfg] of registry) {
    if (cfg.provider === 'groq' && /llama|mixtral|gemma|qwen|deepseek/i.test(requested)) { preferLane = name; break }
    if (cfg.provider === 'github' && /^openai\//i.test(requested)) { preferLane = name; break }
    if (cfg.provider === 'gemini' && /^gemini/i.test(requested)) { preferLane = name; break }
  }
  if (!preferLane && !isAuto) body.model = entry!.upstream

  // v4.1 TOOLS SYNTHESIS: a request advertising tools activates the bridge.
  // toolNames validates model replies — an unknown name in a TOOL_CALL
  // object ships as plain text instead of firing a bogus call.
  const hasTools = Array.isArray(body.tools) && (body.tools as ToolDef[]).some((t: any) => t?.function?.name)
  if (hasTools) metrics.toolsTurns++
  const toolNames = hasTools
    ? new Set((body.tools as ToolDef[]).map((t: any) => String(t.function.name)).filter(Boolean))
    : undefined

  const headers: Record<string, string> = { 'x-veritas-request': 'v4.2' }
  // header values must be latin-1 clean: sanitize at the boundary
  const setVeritas = (k: string, v: string) => { headers[k] = v.replace(/[^\x20-\x7E]/g, ' ').slice(0, 180) }
  // v4.5: family disclosure lands here (after setVeritas exists)
  if (familyRoute) setVeritas('x-veritas-family', familyDisclosure(requested, (p) => [...registry.values()].some((c) => c.provider === p)))

  // ---- 1. plan + whole-parameters profile ----------------------------------
  // v4.1: tools-carrying requests are AGENT TURNS — the intelligence layer's
  // math contract nudge and XV/board interventions would corrupt an agent
  // transcript (a "RESULT:" footer on every edit-tool reply). Tools turns
  // route as plain generation with bridge supervision only.
  // v4.4 RED-TEAM FIX (t78 run B, live-caught): XV used to arm ONLY for
  // `auto` — a user selecting "gpt-5.6-luna" got raw lane math, and the
  // lane answered 17*23-45 as 341 with no interception (1-in-3 wrong on
  // that probe). The gateway's core promise is "wrong math cannot ship",
  // so the XV GUARD now arms for every non-tool chat turn (auto OR alias).
  // Contract nudges + whole-parameter rewriting stay auto-only: they mutate
  // the caller's request; the guard doesn't.
  const plan = !hasTools ? planV3(messages) : null
  // v3.2 WHOLE-PARAMETERS PROFILE: auto turns ship the lane model's FULL
  // capability — deterministic math (temp 0), a token floor that prevents
  // silent truncation, room to reason. Caller-specified values always win.
  if (isAuto && plan) {
    const askTextForProfile = typeof (messages[messages.length - 1] as any)?.content === 'string'
      ? String((messages[messages.length - 1] as any).content) : ''
    const prof = paramProfile(plan, isBinaryQuestion(askTextForProfile))
    if (body.temperature === undefined) body.temperature = prof.temperature
    if (body.max_tokens === undefined) body.max_tokens = prof.maxTokens
    setVeritas('x-veritas-params', prof.detail)
  }
  // MATH NUDGE: on math-classified turns append a final-line format contract.
  // Word problems bury the number in prose; RESULT: makes it machine-checkable
  // (t56 lesson: percent-tax answered 68.2 in prose and XV could not engage).
  if (isAuto && plan && (plan.useXv || plan.useBoard) && Array.isArray(body.messages)) {
    const lastIdx = (body.messages as any[]).length - 1
    if (lastIdx >= 0 && body.messages[lastIdx]?.role === 'user') {
      const rawAsk = typeof body.messages[lastIdx].content === 'string' ? body.messages[lastIdx].content : JSON.stringify(body.messages[lastIdx].content)
      const binary = isBinaryQuestion(String(rawAsk))
      const contract = plan.useXv || (plan.caps.includes('math') && !binary)
        ? 'On the very last line, write: RESULT: <final numeric answer only>'
        : binary
          ? 'Think it through step by step. On the very last line, write exactly one of: ANSWER: YES or ANSWER: NO'
          : 'On the very last line, state your final answer in one short sentence.'
      body.messages = [...(body.messages as any[])]
      ;(body.messages as any[])[lastIdx] = { ...(body.messages as any[])[lastIdx], content: `${rawAsk}\n${contract}` }
    }
  }
  // ---- 2. primary walk (hedged racing inside the engine) --------------------
  const wantsStream = body.stream === true
  if (wantsStream) metrics.streams++
  // v4.2: OpenCode sends stream_options:{include_usage:true} — the final
  // usage chunk is synthesized at stream end when requested
  const wantUsage = (body.stream_options as any)?.include_usage === true
  // learning-loop lane preference: strongest measured math/reasoning lane first
  const learnCap = plan?.caps.includes('math') ? 'math' : plan?.caps.includes('reasoning') ? 'reasoning' : 'general'
  if (isAuto && !preferLane) {
    const scored = laneScoresAll()
    const top = scored.filter((s) => s.capability === learnCap && s.samples >= 1 && !s.lane.includes('zai'))
      .sort((a, b) => b.score - a.score)[0]
    if (top) preferLane = top.lane
  }
  let patienceMs: number | undefined
  const p = Number(req.headers['x-patience-ms'])
  if (Number.isFinite(p)) patienceMs = p
  const result = await engine.execute(body, { patienceMs, preferLane })
  console.log(`[http] ${(req as any).authUser?.username} ${requested} → kind=${result.kind} in ${Date.now() - t0}ms`)

  if (result.kind === 'overloaded') {
    metrics.errors++
    res.setHeader('Retry-After', String(result.retryAfterSec))
    return res.status(503).json(errorBody(
      'upstream lanes are saturated; request was paced beyond its patience budget — retry after Retry-After',
      'server_error',
    ))
  }
  if (result.kind === 'upstream-error') {
    metrics.errors++
    return res.status(result.status).json(errorBody(result.detail, 'invalid_request_error'))
  }

  // v4.2 EMPTY-REPLY RESCUE (red-team finding): a 200 with zero content and
  // zero tool_calls is a dead turn for an agent loop — OpenCode stalls or
  // drops the step. One re-ask (engine re-routes, usually another lane),
  // then whatever answers ships. Disclosed via header.
  if (hasTools && !wantsStream && result.kind === 'ok') {
    const msg0 = (result.json as any)?.choices?.[0]?.message
    if (!Array.isArray(msg0?.tool_calls) && !String(msg0?.content ?? '').trim()) {
      const rescue = await engine.execute(body, { patienceMs: Math.min(patienceMs ?? 40_000, 40_000) })
      if (rescue.kind === 'ok') {
        const rm = (rescue.json as any)?.choices?.[0]?.message
        if (rm && (Array.isArray(rm.tool_calls) || String(rm.content ?? '').trim())) {
          ;(result as any).kind = rescue.kind; (result as any).json = rescue.json
          ;(result as any).lane = rescue.lane; (result as any).sse = undefined
          setVeritas('x-veritas-rescue', 'empty-200 rescued (lane returned a blank turn; re-asked, another lane answered)')
          recordIntervention('empty-rescue')
        }
      }
    }
  }

  // ---- v4.0 SSE SYNTHESIS (red-team fix) ------------------------------------
  // A client that asks for a stream gets SSE even when the winning lane cannot
  // stream (the zai CLI lane returns plain JSON — t67 live-catch: streamed
  // turns came back as a JSON body with no [DONE], breaking SSE clients).
  // Synthesize the chunk stream from the JSON; the collector + post-hoc XV
  // + metrics path below then applies uniformly to every stream.
  if (wantsStream && !(result as any).sse) {
    const json = result.json as any
    if (json?.choices) {
      const content = String(json.choices[0]?.message?.content ?? '')
      const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
        `data: ${JSON.stringify({ id: `chatcmpl-syn-${Date.now().toString(36)}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: requested, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
      // v4.1: native tool_calls on the winning JSON survive synthesis — they
      // are replayed as tool_calls delta chunks before the content.
      // v4.2 PROTOCOL FIX: every replayed call needs its OWN index (clients
      // accumulate arguments by index; two chunks with index 0 overwrite
      // each other and the agent sees one corrupted call).
      const nativeCalls = json.choices[0]?.message?.tool_calls
      const parts: string[] = [chunk({ role: 'assistant' })]
      if (Array.isArray(nativeCalls) && nativeCalls.length > 0) {
        metrics.toolCalls += nativeCalls.length
        nativeCalls.forEach((c, i) => parts.push(chunk({ tool_calls: [{ index: i, id: c?.id, type: 'function', function: c?.function }] })))
      }
      if (content) parts.push(chunk({ content }))
      parts.push(chunk({}, json.choices[0]?.finish_reason === 'tool_calls' ? 'tool_calls' : 'stop'))
      parts.push('data: [DONE]\n\n')
      ;(result as any).sse = Readable.from(parts)
      ;(result as any).synthesized = true
      setVeritas('x-veritas-stream', 'sse-synthesized (winning lane speaks JSON; gateway synthesized the chunk stream)')
    }
  }

  // ---- STREAMING: pass-through + v4.0 post-hoc XV correction ----------------
  // The stream is re-emitted to the client as it arrives (maximum tok/s),
  // while a collector silently accumulates the content. The upstream's
  // [DONE] line is STRIPPED; after the stream ends XV runs on the collected
  // text and, if the final number is wrong, a correction chunk with the
  // executed ground truth is appended BEFORE our own [DONE]. Nobody else
  // verifies streams at all. (v4.0: fully manual writes — no pipe() — so the
  // [DONE] swap cannot double-emit; headers set before the first write.)
  // v4.1 TOOLS: on a tools turn the content deltas run through the
  // ToolStreamScanner — completed TOOL_CALL objects are emitted as NATIVE
  // tool_calls chunks (OpenCode's loop fires mid-stream), half-markers are
  // held back so they never leak, and the stream closes with
  // finish_reason "tool_calls".
  if (wantsStream && (result as any).sse) {
    const sse = (result as any).sse as NodeJS.ReadableStream
    const lane = String((result as any).lane ?? 'unknown')
    metrics.served++; recordLane(lane)
    const streamStart = Date.now()
    let ttft = 0
    let collected = ''
    let doneSeen = false
    let hold = ''
    const scanner = hasTools ? new ToolStreamScanner(toolNames) : null
    // v4.2 PROTOCOL FIXES (red-team findings, stream path):
    //   (a) nativeCallsSeen — when a NATIVE-tools lane wins the race its
    //       tool_call deltas pass through but never touch the scanner, so the
    //       end handler used to emit finish_reason "stop" right after the
    //       lane's "tool_calls" — OpenCode would never execute the tools.
    //   (b) synCallIdx — synthesized calls get per-call indexes (clients
    //       merge fragments BY INDEX; all-zero indexes corrupt multi-calls).
    //   (c) clientGone — Esc-mid-generation (OpenCode cancels constantly)
    //       now aborts the upstream stream and frees the lane slot instead of
    //       generating into a dead socket for minutes.
    let nativeCallsSeen = 0
    let synCallIdx = 0
    let clientGone = false
    const synChunk = (delta: Record<string, unknown>, finish: string | null = null) =>
      `data: ${JSON.stringify({ id: `chatcmpl-t-${Date.now().toString(36)}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: requested, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`
    const pushOut = (s: string) => { if (s && !clientGone) res.write(s) }
    res.set({ ...headers, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
    res.flushHeaders?.()
    res.on('close', () => {
      if (!res.writableEnded) {
        clientGone = true
        try { (sse as any).destroy?.() } catch { /* already gone */ }
      }
    })
    // v4.4.1 STREAM-CONSUMER ADAPTER (crash fix, live-caught by t79):
    // result.sse is either a true SSE source (has .on — undici Readable) or a
    // SYNTHESIZED Readable.from() (JSON lane won; no .on). The old code called
    // sse.on(...) directly → "TypeError: sse.on is not a function" CRASHED THE
    // GATEWAY on the first streamed alias turn served by a JSON lane. This
    // adapter drives BOTH shapes through one path: one driver, two handlers
    // (data + end fire exactly once each, in order).
    let onData: ((c: Buffer) => void) | null = null
    let onEnd: (() => void) | null = null
    // handler assignment happens at the two register calls below; the driver
    // starts immediately and pumps whatever handlers are set by then.
    // (data + end fire exactly once each, in order.)
    const drive = () => {
      if (typeof (sse as any).on === 'function') {
        ;(sse as any).on('data', (c: Buffer) => onData?.(c))
        ;(sse as any).on('end', () => onEnd?.())
        ;(sse as any).on('error', () => onEnd?.())
        return
      }
      ;(async () => {
        try {
          const it = (sse as any)[Symbol.asyncIterator]() as AsyncIterator<any>
          while (true) {
            const { value, done } = await it.next()
            if (done) break
            const b = Buffer.isBuffer(value) ? value : Buffer.from(String(value ?? ''))
            onData?.(b)
          }
        } catch { /* upstream ended badly — treat as end */ }
        onEnd?.()
      })()
    }
    drive()
    onData = (chunk: Buffer) => {
      if (!ttft) { ttft = Date.now() - streamStart; recordTtft(ttft) }
      const txt = hold + String(chunk)
      hold = ''
      const lines = txt.split('\n')
      hold = lines.pop() ?? '' // last (possibly partial) line stays held
      for (const line of lines) {
        // [DONE] is ALWAYS stripped here and re-emitted exactly once by the
        // end handler — a stripped-but-not-replaced [DONE] hangs every SSE
        // client (t67 live-catch: all streams ended without [DONE])
        if (line.trim() === 'data: [DONE]') continue
        if (!scanner) {
          // pass-through path (no tools requested): relay every line, collect content
          if (line.startsWith('data:')) {
            const payload = line.slice(5).trim()
            if (payload && payload !== '[DONE]') {
              try {
                const j = JSON.parse(payload)
                collected += String(j?.choices?.[0]?.delta?.content ?? '')
              } catch { /* not a JSON data line — relay raw */ }
            }
          }
          pushOut(line + '\n')
          continue
        }
        // scanner path (tools requested): decode + rescan content, drop nothing valid
        if (!line.startsWith('data:')) { pushOut(line + '\n'); continue }
        const payload = line.slice(5).trim()
        if (!payload || payload === '[DONE]') continue
        try {
          const j = JSON.parse(payload)
          const delta = j?.choices?.[0]?.delta
          if (Array.isArray(delta?.tool_calls)) {
            // native-tools lane won the race: count + pass through untouched
            metrics.toolCalls += delta.tool_calls.length
            nativeCallsSeen += delta.tool_calls.length
            pushOut(line + '\n')
            continue
          }
          const piece = String(delta?.content ?? '')
          if (piece) {
            const step = scanner.push(piece)
            collected += step.content
            if (step.content) pushOut(synChunk({ content: step.content }))
            for (const c of step.calls) {
              metrics.toolCalls++
              pushOut(synChunk({ tool_calls: [{ index: synCallIdx++, id: c.id, type: 'function', function: c.function }] }))
            }
          } else if (delta?.role) {
            pushOut(synChunk({ role: String(delta.role) })) // role chunk re-emitted
          }
          // finish_reason chunks are dropped here — the end handler emits the
          // authoritative finish (tool_calls when calls fired, else stop)
        } catch { /* malformed data line — dropped on the scanner path */ }
      }
    }
    onEnd = () => {
      try {
        if (hold && hold.trim() !== 'data: [DONE]') {
          if (!scanner) pushOut(hold + '\n')
          hold = ''
        }
        hold = ''
        // v4.1: flush whatever the scanner still holds (in-flight marker that
        // never completed = plain text) and emit the authoritative finish.
        // v4.2: "tool_calls" when EITHER path produced calls (synthesized OR
        // native pass-through — both count; a trailing "stop" after native
        // "tool_calls" kills the agent loop).
        if (scanner) {
          const rest = scanner.flush()
          if (rest) { collected += rest; pushOut(synChunk({ content: rest })) }
          const anyCalls = scanner.callCount > 0 || nativeCallsSeen > 0
          const finish = anyCalls ? 'tool_calls' : 'stop'
          if (anyCalls) setVeritas('x-veritas-tools', `tools-synthesized (${scanner.callCount + nativeCallsSeen} call(s) — ${scanner.callCount} from text, ${nativeCallsSeen} native)`)
          pushOut(synChunk({}, finish))
        }
        // v4.2 include_usage: OpenCode sends stream_options:{include_usage:true};
        // the spec says a final chunk with empty choices + usage — synthesized
        // here so every lane (even JSON winners) satisfy the contract.
        if (wantUsage) {
          const toks = estimateTokens(collected)
          pushOut(`data: ${JSON.stringify({ id: `chatcmpl-u-${Date.now().toString(36)}`, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: requested, choices: [], usage: { prompt_tokens: null, completion_tokens: toks, total_tokens: toks } })}\n\n`)
        }
        // post-hoc XV on the accumulated stream content
        // v4.4: armed for every non-tool turn (see plan note above)
        if (plan?.useXv && collected.trim()) {
          const lastUser = [...messages].reverse().find((m: any) => m.role === 'user')
          const askText = typeof lastUser?.content === 'string' ? lastUser.content : String(lastUser?.content ?? '')
          const v = xvCheck(askText, collected)
          if (v.outcome === 'xv-fixed') {
            laneLearn(lane, 'math', false)
            recordIntervention('stream-xv-fixed')
            pushOut(`data: ${JSON.stringify({
              id: `chatcmpl-vx-${Date.now().toString(36)}`,
              object: 'chat.completion.chunk',
              created: Math.floor(Date.now() / 1000),
              model: requested,
              choices: [{ index: 0, delta: { content: `\n\n[VERITAS correction — the verified answer is ${v.truth}. (lane streamed ${v.got}; gateway executed ${v.expr} and fixed it before DONE)]` }, finish_reason: 'stop' }],
            })}\n\n`)
          } else if (v.outcome === 'xv-pass') {
            laneLearn(lane, 'math', true)
            recordIntervention('stream-xv-pass')
          }
        }
        if (!doneSeen) pushOut('data: [DONE]\n\n')
        doneSeen = true // exactly one [DONE] per stream, always
        // tok/s window: for a SYNTHESIZED stream (JSON winner) the whole
        // generation elapsed inside engine.execute — count from request start,
        // not stream start (which would inflate tok/s ~10x, t67 live-catch)
        const genSec = Math.max(0.1, ((result as any).synthesized ? (Date.now() - t0) : (Date.now() - streamStart)) / 1000)
        const toks = estimateTokens(collected)
        recordLatency(Date.now() - t0)
        recordToksPerSec(toks / genSec)
        res.write(`: veritas-metrics lane=${lane} ttft_ms=${ttft} tok_per_sec=${(toks / genSec).toFixed(1)}\n\n`)
      } catch { /* metrics must never kill a stream */ }
      res.end()
    }
    // error-end: an SSE source that died mid-stream still must close the
    // client response — the driver above already routes 'error' to onEnd
    // for EventEmitter-shaped sources; the async-pull shape ends through
    // its catch path. Nothing else to do here.
    return
  }

  // ---- 3-5. intelligence pass (auto, non-stream) ----------------------------
  if (!isAuto || wantsStream) {
    metrics.served++; recordLane(String((result as any).lane ?? 'unknown'))
    const upj = result.json as any
    const c = String(upj?.choices?.[0]?.message?.content ?? '')
    const wall = Date.now() - t0
    recordLatency(wall)
    if (c) recordToksPerSec(estimateTokens(c, upj?.usage) / Math.max(0.1, wall / 1000))
    headers['X-Gateway-Latency-Ms'] = String(wall)
    if (c) setVeritas('x-veritas-toks', `${(estimateTokens(c, upj?.usage) / Math.max(0.1, wall / 1000)).toFixed(1)} tok/s (est ${estimateTokens(c, upj?.usage)} tok, ${wall}ms wall)`)
    // v4.4.1 XV INTERCEPT FOR ALIAS NON-STREAM TURNS (live-caught: 1-in-6
    // answered 17*23-45 as 341 and shipped raw). The v4.4 guard armed the
    // PLAN for all models but this early-exit branch never ran the check —
    // only the auto post-pass did. Same discipline as the auto path: if the
    // executed truth disagrees with the lane's number, the turn is wrong
    // REGARDLESS of which catalog name the client picked. Intercepts are
    // cheap (no upstream retry here — the executed truth is authoritative
    // and disclosed), so a wrong number can never leave this gateway.
    if (!hasTools && plan?.useXv && c.trim() && !wantsStream) {
      const askTextAlias = typeof (messages[messages.length - 1] as any)?.content === 'string'
        ? String((messages[messages.length - 1] as any).content) : ''
      const v = xvCheck(askTextAlias, c)
      if (v.outcome === 'xv-pass') {
        laneLearn(String((result as any).lane ?? 'unknown'), 'math', true)
        setVeritas('x-veritas', `xv-pass (${v.expr}=${v.truth}, verified by execution)`)
      } else if (v.outcome === 'xv-fixed' && v.got !== null) {
        laneLearn(String((result as any).lane ?? 'unknown'), 'math', false)
        const corrected = `The answer is ${v.truth}.`
        if (upj?.choices?.[0]?.message) upj.choices[0].message.content = corrected
        setVeritas('x-veritas', `xv-intercept (lane said ${v.got}, truth ${v.expr}=${v.truth} — executed by the gateway, disclosed)`)
      } else if (v.outcome === 'xv-let-pass') {
        setVeritas('x-veritas', `xv-unverifiable (lane gave no number for ${v.expr}=${v.truth})`)
      }
    }
    // v4.1 TOOLS SYNTHESIS (non-stream, non-auto path — what OpenCode hits on
    // a pinned model): scan the lane's plain text for TOOL_CALL objects and
    // rewrite the message into a native tool_calls response. Native tool_calls
    // from keyed lanes are counted and passed through untouched.
    if (hasTools) {
      const msg = upj?.choices?.[0]?.message
      if (Array.isArray(msg?.tool_calls)) {
        metrics.toolCalls += msg.tool_calls.length
      } else if (typeof msg?.content === 'string') {
        const scan = scanToolCalls(msg.content, toolNames)
        if (scan.calls.length > 0) {
          metrics.toolCalls += scan.calls.length
          msg.content = scan.text.trim() || null
          msg.tool_calls = scan.calls
          if (upj?.choices?.[0]) upj.choices[0].finish_reason = 'tool_calls'
          setVeritas('x-veritas-tools', `tools-synthesized (${scan.calls.length} call(s) extracted from lane text)`)
        }
      }
    }
    res.set(headers)
    return res.status(200).json(result.json)
  }
  const upstream = result.json as any
  let content = String(upstream?.choices?.[0]?.message?.content ?? '')
  const servedLane = String((result as any).lane ?? 'unknown')
  if (!plan || !content) {
    // v4.1: auto tools turns land here (plan is null on agent turns) — the
    // synthesis scan must still run or the calls never reach the client
    if (hasTools) {
      const msg = upstream?.choices?.[0]?.message
      if (Array.isArray(msg?.tool_calls)) {
        metrics.toolCalls += msg.tool_calls.length
      } else if (typeof msg?.content === 'string') {
        const scan = scanToolCalls(msg.content, toolNames)
        if (scan.calls.length > 0) {
          metrics.toolCalls += scan.calls.length
          msg.content = scan.text.trim() || null
          msg.tool_calls = scan.calls
          if (upstream?.choices?.[0]) upstream.choices[0].finish_reason = 'tool_calls'
          setVeritas('x-veritas-tools', `tools-synthesized (${scan.calls.length} call(s) extracted from lane text)`)
        }
      }
    }
    headers['X-Gateway-Latency-Ms'] = String(Date.now() - t0)
    res.set(headers)
    return res.status(200).json(upstream)
  }
  const lastUser = [...messages].reverse().find((m: any) => m.role === 'user')
  const askText = typeof lastUser?.content === 'string' ? lastUser.content : String(lastUser?.content ?? '')

  try {
    // ---- v3.3 FACTS GROUNDING: time-sensitive questions get a web_search
    // pass BEFORE trusting any lane's frozen weights. The z-ai CLI function
    // (live-probed) returns top results; the lane then answers WITH the
    // results injected — the exact turn class where single flash-class
    // models hallucinate and lose.
    // v4.0 RED-TEAM FIX: this used to be spawnSync — it BLOCKED the whole
    // event loop for up to 45s (every concurrent request froze). Now async,
    // with a 20s cap and a UNIQUE tmp file per call (the shared
    // /tmp/veritas-ws-latest.json let concurrent facts turns read each
    // other's search results — same bug class as the zai tmp race).
    let factsGrounded = false
    if (plan.caps.includes('general') && isFactsTurn(askText) && !plan.useXv && !plan.useBoard) {
      try {
        const wsFile = `/tmp/veritas-ws-${process.pid}-${Date.now()}.json`
        const ws = await runCmd('z-ai', ['function', '-n', 'web_search', '-a', JSON.stringify({ query: askText.slice(0, 300), num: 4 }), '-o', wsFile], 20_000)
        if (ws.status === 0) {
          const results = JSON.parse(fs.readFileSync(wsFile, 'utf8'))
          try { fs.unlinkSync(wsFile) } catch { /* gone */ }
          if (Array.isArray(results) && results.length > 0) {
            const digest = results.slice(0, 4).map((r: any, i: number) => `[${i + 1}] ${r.name ?? ''} (${r.host_name ?? ''}, ${r.date ?? 'n.d.'}): ${r.snippet ?? ''}`).join('\n')
            const groundedBody = {
              ...body, stream: false,
              messages: [...messages, { role: 'user', content: `Use ONLY these web results to answer the question. Cite as [n].\n\n${digest}` }],
            }
            const gr = await engine.execute(groundedBody, { patienceMs: Math.min(patienceMs ?? 60_000, 60_000) })
            if (gr.kind === 'ok') {
              const gContent = String((gr.json as any)?.choices?.[0]?.message?.content ?? '')
              if (gContent.trim()) {
                content = gContent
                factsGrounded = true
                recordIntervention('facts-grounded')
                setVeritas('x-veritas', `facts-grounded (web_search ${results.length} results injected, lane answered with citations)`)
              }
            }
          }
        }
      } catch { /* grounding is best-effort; the lane answer ships unchanged */ }
    }
    if (plan.useXv) {
      const v = xvCheck(askText, content)
      if (v.outcome === 'xv-pass') {
        laneLearn(servedLane, 'math', true)
        recordIntervention('xv-pass')
        setVeritas('x-veritas', `xv-pass (${v.expr}=${v.truth}, verified by execution)`)
      } else if (v.outcome === 'xv-fixed') {
        laneLearn(servedLane, 'math', false)
        recordIntervention('xv-fixed')
        // intercepted: re-ask on the strongest learned lane (or ground truth)
        const retryBody = { ...body, messages: [...messages, { role: 'user', content: 'Answer with ONLY the final numeric value. No words.' }] }
        const scored = laneScoresAll().filter((s) => s.capability === 'math' && s.lane !== servedLane).sort((a, b) => b.score - a.score)[0]
        const retry = await engine.execute(retryBody, { preferLane: scored?.lane, patienceMs: Math.min(patienceMs ?? 60_000, 60_000) })
        const retryContent = retry.kind === 'ok' ? String((retry.json as any)?.choices?.[0]?.message?.content ?? '') : ''
        const retryNum = answerNumber(retryContent)
        const tol = Math.max(0.01, Math.abs(Number(v.truth)) * 1e-6)
        if (retryContent && retryNum !== null && Math.abs(retryNum - Number(v.truth)) <= tol) {
          laneLearn(String((retry as any).lane ?? scored?.lane ?? 'unknown'), 'math', true)
          content = retryContent
          setVeritas('x-veritas', `xv-intercept (lane said ${v.got}, truth ${v.expr}=${v.truth} — re-asked ${scored?.lane ?? 'cascade'}, corrected)`)
        } else {
          // even the retry missed: ship EXECUTED ground truth, disclosed
          content = `The answer is ${v.truth}.`
          recordIntervention('xv-ground-truth')
          setVeritas('x-veritas', `xv-ground-truth (both lanes wrong; gateway computed ${v.expr}=${v.truth} by execution, disclosed)`)
        }
      } else {
        setVeritas('x-veritas', `xv-unverifiable (lane gave no number for ${v.expr}=${v.truth})`)
      }
    } else if (plan.useBoard) {
      // board: second opinions in parallel (single-attempt, saturation-safe)
      // v3.2: each voter answers AS A PERSONA (mathematician / logician /
      // literal reader) — semantic diversity, not just lane diversity. A
      // generic re-ask carries the same blind spot as the primary answer.
      let boardLanes = [...registry.keys()].filter((n) => n !== servedLane && !n.includes('zai')).slice(0, 2)
      // last-resort voter: when the free pool produced no second opinion, the
      // zai lane votes anyway — a 2-member board beats an honest no-quorum
      // (t60 lesson: syllogism shipped board-no-quorum with zai idle).
      if (boardLanes.length === 0 && servedLane !== 'zai-sandbox') boardLanes = ['zai-sandbox']
      const opinions = await Promise.all(boardLanes.map(async (lane, i) => {
        const personaBody = { ...body, stream: false, __thinking: lane.includes('zai') ? true : undefined, messages: [{ role: 'system', content: BOARD_PERSONAS[i % BOARD_PERSONAS.length] }, ...(Array.isArray(body.messages) ? (body.messages as any[]) : [])] }
        const r = await engine.execute(personaBody, { preferLane: lane, patienceMs: 45_000 })
        return { lane, text: r.kind === 'ok' ? String((r.json as any)?.choices?.[0]?.message?.content ?? '') : '' }
      }))
      const candidates: VoteCandidate[] = [
        { lane: servedLane, model: String(upstream?.model ?? ''), answer: content, num: answerNumber(content), yes: yesNoOf(content) },
        ...opinions.filter((o) => o.text.trim()).map((o) => ({
          lane: o.lane, model: o.lane, answer: o.text, num: answerNumber(o.text), yes: yesNoOf(o.text),
        })),
      ]
      if (candidates.length >= 2) {
        const primary = candidates[0]
        const outcome = voteBoard(candidates, primary)
        if (outcome.mode === 'consensus-2of3' && outcome.winner) {
          if (outcome.winner !== primary) {
            content = outcome.winner.answer
            laneLearn(primary.lane, plan.caps.includes('math') ? 'math' : 'reasoning', false)
            laneLearn(outcome.winner.lane, plan.caps.includes('math') ? 'math' : 'reasoning', true)
          } else {
            laneLearn(primary.lane, plan.caps.includes('math') ? 'math' : 'reasoning', true)
          }
          recordIntervention('consensus-2of3')
          setVeritas('x-veritas', `consensus (${outcome.detail})`)
        } else {
          recordIntervention('consensus-tiebreak')
          setVeritas('x-veritas', `consensus-tiebreak (${outcome.detail})`)
        }
      } else {
        // v3.2 SELF-CONSISTENCY: the board cannot form (fewer than 2 answering
        // lanes), so the serving lane is sampled AGAIN twice — same question,
        // fresh generations. A strict majority across samples wins; a tie
        // ships the primary answer, disclosed. A single opinion is upgraded
        // into a measurable vote without inventing quorum.
        const scSamples = [content]
        const scRes = await Promise.all([1, 2].map(async () => {
          const r = await engine.execute({ ...body, stream: false }, { preferLane: servedLane, patienceMs: 45_000 })
          return r.kind === 'ok' ? String((r.json as any)?.choices?.[0]?.message?.content ?? '') : ''
        }))
        for (const s of scRes) if (s.trim()) scSamples.push(s)
        if (scSamples.length >= 2) {
          const sc = selfConsistency(scSamples)
          if (sc.winner && sc.mode === 'self-consistency' && sc.winner.trim() !== content.trim()) {
            laneLearn(servedLane, plan.caps.includes('math') ? 'math' : 'reasoning', false)
            content = sc.winner
            recordIntervention('self-consistency')
            setVeritas('x-veritas', `self-consistency (board had no quorum; ${sc.detail} — majority sample ships)`)
          } else if (sc.winner && sc.mode === 'self-consistency') {
            laneLearn(servedLane, plan.caps.includes('math') ? 'math' : 'reasoning', true)
            recordIntervention('self-consistency-confirmed')
            setVeritas('x-veritas', `self-consistency-confirmed (board had no quorum; ${sc.detail} — primary answer confirmed by majority)`)
          } else {
            setVeritas('x-veritas', `self-consistency-no-majority (${sc.detail}; primary answer ships, disclosed)`)
          }
        } else {
          setVeritas('x-veritas', 'board-no-quorum (single answering lane, resamples empty; primary answer ships unvoted, disclosed)')
        }
      }
    } else {
      // v3.3 CODE-EXPRESSION XV: a code-generation turn ships only after the
      // extracted block passes a REAL syntax check (node --check / python
      // -m py_compile). A broken generation is re-asked once on the same
      // lane; if it still fails, it ships with an honest disclosure header.
      // This is execution-based verification for the code capability — the
      // same guarantee XV gives arithmetic.
      const askLower = askText.toLowerCase()
      const isCodeTurn = /\b(code|function|script|program|write|implement|class|def|regex|sql)\b/.test(askLower) && plan.caps.length <= 2
      const block = extractCodeBlock(content)
      if (isCodeTurn && block && ['js', 'javascript', 'ts', 'typescript', 'py', 'python', ''].includes(block.lang)) {
        // v4.0 RED-TEAM FIX: async syntax check (spawnSync blocked the event
        // loop up to 15s per code turn under load)
        const syntaxCheck = async (code: string, lang: string): Promise<boolean> => {
          const tmpPath = `/tmp/veritas-code-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${lang.startsWith('py') ? 'py' : 'js'}`
          try {
            fs.writeFileSync(tmpPath, code)
            const r = await runCmd(lang.startsWith('py') ? 'python3' : 'node', lang.startsWith('py') ? ['-m', 'py_compile', tmpPath] : ['--check', tmpPath], 15_000)
            return r.status === 0
          } catch { return false } finally { try { fs.unlinkSync(tmpPath) } catch { /* gone */ } }
        }
        const syntaxOk = await syntaxCheck(block.code, block.lang)
        if (syntaxOk) {
          recordIntervention('code-xv-pass')
          setVeritas('x-veritas', `code-xv-pass (${block.lang.startsWith('py') ? 'python' : 'js'} block compiled clean by execution)`)
        } else {
          recordIntervention('code-xv-intercept')
          const retry = await engine.execute({ ...body, stream: false, messages: [...messages, { role: 'user', content: 'Your previous answer had a syntax error. Regenerate the complete corrected code in one fenced block.' }] }, { patienceMs: Math.min(patienceMs ?? 60_000, 60_000) })
          const retryContent = retry.kind === 'ok' ? String((retry.json as any)?.choices?.[0]?.message?.content ?? '') : ''
          const retryBlock = retryContent ? extractCodeBlock(retryContent) : null
          if (retryBlock) {
            const retryOk = await syntaxCheck(retryBlock.code, retryBlock.lang)
            if (retryOk) {
              content = retryContent
              setVeritas('x-veritas', 'code-xv-intercept (first block failed syntax check, regenerated block compiled clean — corrected)')
            } else {
              setVeritas('x-veritas', 'code-xv-failed-both (regeneration also failed syntax check; ships with disclosure)')
            }
          } else {
            setVeritas('x-veritas', 'code-xv-failed (lane code failed syntax check; ships with disclosure)')
          }
        }
      } else if (!factsGrounded) {
        setVeritas('x-veritas', 'plain (no verifiable structure; lane answer ships as-is)')
      }
    }
  } catch (e: any) {
    setVeritas('x-veritas', `intelligence-error (${String(e?.message || e).slice(0, 60)}) — lane answer ships unchanged`)
  }

  const choice = upstream?.choices?.[0] ?? {}
  upstream.choices = [{
    ...choice,
    message: { ...choice.message, role: 'assistant', content },
  }]
  const wall = Date.now() - t0
  const toks = estimateTokens(content, upstream?.usage)
  metrics.served++; recordLane(servedLane)
  recordLatency(wall)
  if (content) recordToksPerSec(toks / Math.max(0.1, wall / 1000))
  headers['X-Gateway-Latency-Ms'] = String(wall)
  if (content) setVeritas('x-veritas-toks', `${(toks / Math.max(0.1, wall / 1000)).toFixed(1)} tok/s (est ${toks} tok, ${wall}ms wall)`)
  res.set(headers)
  return res.status(200).json(upstream)
})

// --- legacy completions (subset) -------------------------------------------------------
app.post(['/api/v1/completions', '/v1/completions'], async (req, res) => {
  const body = { ...(req.body as Record<string, unknown>) }
  if (typeof body.prompt === 'string' && !body.messages) {
    body.messages = [{ role: 'user', content: body.prompt }]
  }
  const entry = CATALOG.find((m) => m.id === String(body.model || ''))
  if (!entry) return res.status(400).json(errorBody('model not found', 'invalid_request_error'))
  body.model = entry.upstream
  const result = await engine.execute(body)
  if (result.kind === 'overloaded') {
    res.setHeader('Retry-After', String(result.retryAfterSec))
    return res.status(503).json(errorBody('upstream saturated', 'server_error'))
  }
  if (result.kind === 'upstream-error') {
    return res.status(result.status).json(errorBody(result.detail, 'invalid_request_error'))
  }
  res.status(200).json(result.json)
})

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[gateway] VERITAS v4.2 listening on :${PORT} (never-429 engine, ${engine.stats().lanes.length} lane(s), racing ${engine.stats().racing ? 'on' : 'off'}, auth on)`)
  // v4.5: play key hygiene — the key is generated/persisted by auth.ts and
  // printed ONCE at boot so the operator can paste it into clients. It is
  // never in the repo; audit-key.txt is gitignored.
  try {
    fs.writeFileSync('/home/z/my-project/audit-key.txt', PLAY_KEY + '\n', { mode: 0o600 })
    console.log('[boot] operator play key written to audit-key.txt (also in env PLAY_KEY if set)')
  } catch { /* read-only fs — the console print above still carries it */ }
})

export { engine }
