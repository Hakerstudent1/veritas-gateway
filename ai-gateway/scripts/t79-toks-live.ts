// t79 — REAL throughput measurement per model (v4.4.1). The user challenged
// "token/sec is 2.5 only" — that figure was ONE long XV turn on the anonymous
// tier (71 tok / 28.8 s wall, cadence-parked). This script measures what the
// lanes actually sustain NOW: a real generation-length answer, wall-clock,
// tokens (usage when the lane reports it, else est), tok/s, and TTFT on the
// streamed variant. Output: JSON per model → printed table + saved file.
// Usage: BASE=http://localhost:3000 KEY=<play key> tsx scripts/t79-toks-live.ts
import { fetch as undiciFetch } from 'undici'

const BASE = process.env.BASE || 'http://localhost:3000'
const KEY = process.env.KEY || ''
const H = { 'Authorization': `Bearer ${KEY}`, 'Content-Type': 'application/json' }
const MODELS = (process.env.MODELS || 'auto,gpt-6.3-astra,gpt-5.6-luna,claude-opus-5.5,gemini-4-argon,deepseek-v4-pro').split(',')

// a prompt that demands a real generation (~150-250 tokens), not "OK"
const PROMPT = 'Explain in about 120 words why the sky is blue, then list 3 secondary colors.'

async function one(model: string, stream: boolean) {
  // Upstream reality (live-caught t79 run 1): right after a non-stream call,
  // an anonymous-tier node can return a degenerate "…" answer in ~1.3 s.
  // That IS the tier's documented instability — a measurement must survive
  // it: retry once (labeled) when the answer is under 10 chars.
  for (let attempt = 1; attempt <= 2; attempt++) {
    const r = await oneAttempt(model, stream)
    if (!r.error && (r.chars ?? 0) >= 10) return { ...r, degenerateRetries: attempt - 1 }
    if (attempt === 1) await new Promise((s) => setTimeout(s, 1500))
    else return { ...r, degenerateRetries: 1 }
  }
  return { model, stream, error: 'unreachable' }
}

async function oneAttempt(model: string, stream: boolean) {
  const t0 = Date.now()
  let firstTokMs: number | null = null
  let text = ''
  let usage: any = null
  if (!stream) {
    const r = await undiciFetch(`${BASE}/v1/chat/completions`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ model, stream: false, messages: [{ role: 'user', content: PROMPT }] }),
      signal: AbortSignal.timeout(180_000),
    })
    if (!r.ok) return { model, stream, error: `HTTP ${r.status}` }
    const j: any = await r.json()
    text = String(j?.choices?.[0]?.message?.content ?? '')
    usage = j?.usage ?? null
  } else {
    const r = await undiciFetch(`${BASE}/v1/chat/completions`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ model, stream: true, messages: [{ role: 'user', content: PROMPT }] }),
      signal: AbortSignal.timeout(180_000),
    })
    if (!r.ok) return { model, stream, error: `HTTP ${r.status}` }
    const body = r.body!
    const reader = body[Symbol.asyncIterator]()
    let buf = ''
    let lane = ''
    for await (const chunk of reader as any) {
      const piece = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : (typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
      buf += piece
      const lines = buf.split('\n')
      buf = lines.pop() || ''
      for (const line of lines) {
        if (line.startsWith(': veritas-metrics')) { lane = line; continue }
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (payload === '[DONE]') continue
        try {
          const j = JSON.parse(payload)
          const delta = j?.choices?.[0]?.delta?.content
          if (typeof delta === 'string' && delta.length) {
            if (firstTokMs === null) firstTokMs = Date.now() - t0
            text += delta
          }
          if (j?.usage) usage = j.usage
        } catch { /* keep-alive/odd line */ }
      }
    }
    if (process.env.DEBUG_RAW) process.stdout.write(`RAW[${model}]: ${JSON.stringify({ lane, textLen: text.length, head: text.slice(0, 40) })}\n`)
  }
  const wallMs = Date.now() - t0
  const toks = Number(usage?.completion_tokens) > 0 ? Number(usage.completion_tokens) : Math.max(1, Math.round(text.length / 4))
  const genSec = Math.max(0.1, wallMs / 1000)
  return {
    model, stream, wallMs, firstTokMs, chars: text.length,
    tokens: toks, tokSec: Math.round((toks / genSec) * 10) / 10,
    source: Number(usage?.completion_tokens) > 0 ? 'usage' : 'est(chars/4)',
    preview: text.slice(0, 60).replace(/\n/g, ' '),
  }
}

const out: any[] = []
for (const m of MODELS) {
  for (const stream of [false, true]) {
    const r = await one(m.trim(), stream)
    out.push(r)
    if (r.error) console.log(`${m} stream=${stream}: ERROR ${r.error}`)
    else console.log(`${m} stream=${stream}: ${(r as any).tokSec} tok/s — ${(r as any).tokens} tok in ${(r as any).wallMs} ms${(r as any).firstTokMs !== null ? ` (TTFT ${(r as any).firstTokMs} ms)` : ''} [${(r as any).source}] "${(r as any).preview}…"`)
  }
}
const fs = await import('node:fs')
fs.writeFileSync('/home/z/my-project/download/t79-toks-live.json', JSON.stringify(out, null, 2))
console.log(`\n${out.filter((r) => !r.error).length}/${out.length} rows measured → download/t79-toks-live.json`)
