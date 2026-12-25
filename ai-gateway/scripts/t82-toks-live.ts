// t82 — v4.6 live tok/s benchmark (the "increase token/sec" baseline).
// Measures, per mode: non-stream and stream (TTFT + tok/s), 3 rounds each,
// ~150-token generation, real clock, real upstream. Writes
// /home/z/my-project/download/t82-toks-live.json. Exit 0 = ran.
// Truth rule T1: only measured numbers; failures recorded, never smoothed.
import fs from 'node:fs'
const KEY = fs.readFileSync('/home/z/my-project/audit-key.txt', 'utf8').trim()
const BASE = 'http://localhost:3000'

const MODELS = ['auto', 'gpt-6.3-astra', 'gpt-5.6-luna']

async function one(model: string, stream: boolean) {
  const t0 = Date.now()
  const body: any = {
    model, stream,
    messages: [{ role: 'user', content: 'Write a short paragraph (about 120 words) explaining why the sky is blue. Plain prose only, no headings.' }],
  }
  const res = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
  })
  if (!res.ok && !stream) return { model, stream, error: `HTTP ${res.status}`, http: res.status }
  let ttftMs: number | undefined
  let text = ''
  let usage: any = undefined
  if (stream) {
    const reader = res.body!.getReader()
    const dec = new TextDecoder()
    let buf = ''
    let firstChunkAt: number | undefined
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop()!
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') continue
        try {
          const j = JSON.parse(data)
          if (j.usage) usage = j.usage
          const delta = j.choices?.[0]?.delta?.content
          if (typeof delta === 'string' && delta) {
            if (firstChunkAt === undefined) firstChunkAt = Date.now()
            text += delta
          }
        } catch { /* partial line */ }
      }
    }
    ttftMs = firstChunkAt ? firstChunkAt - t0 : undefined
  } else {
    const j = await res.json().catch(() => ({} as any))
    usage = j.usage
    text = j.choices?.[0]?.message?.content ?? ''
  }
  const totalMs = Date.now() - t0
  // completion_tokens preferred; fallback: word-ish estimate from text length
  const toks = usage?.completion_tokens ?? Math.round(text.length / 4)
  return {
    model, stream, http: res.status, totalMs, ttftMs,
    completionTokens: toks,
    tokSec: +(toks / (totalMs / 1000)).toFixed(1),
    error: text ? undefined : 'empty reply',
  }
}

const results: any[] = []
for (const model of MODELS) {
  for (const stream of [false, true]) {
    for (let r = 0; r < 3; r++) {
      // v4.6 fix: a single network-level throw (undici HeadersTimeoutError,
      // socket reset) used to crash the whole suite and lose ALL evidence.
      // Every round is independently guarded; evidence file updated per round.
      let out: any
      try {
        out = await one(model, stream)
      } catch (e: any) {
        out = { model, stream, round: r + 1, error: `network: ${String(e?.cause?.code || e?.message || e).slice(0, 80)}` }
      }
      out.round = r + 1
      results.push(out)
      fs.writeFileSync('/home/z/my-project/download/t82-toks-live.json', JSON.stringify(results, null, 2))
      console.log(`${model} stream=${stream} r${r + 1}: ${out.error ? 'ERR ' + out.error : `${out.tokSec} tok/s (TTFT ${out.ttftMs ?? '-'}ms, ${out.completionTokens} toks, ${out.totalMs}ms)`}`)
      await new Promise((res) => setTimeout(res, 3000)) // lane recovery gap
    }
  }
}
fs.writeFileSync('/home/z/my-project/download/t82-toks-live.json', JSON.stringify(results, null, 2))
const ok = results.filter((r) => !r.error && r.tokSec > 0)
if (ok.length) {
  const streamOn = ok.filter((r) => r.stream)
  const streamOff = ok.filter((r) => !r.stream)
  const avg = (a: any[]) => +(a.reduce((s, r) => s + (r.tokSec ?? 0), 0) / a.length).toFixed(1)
  const ttft = +(streamOn.filter((r) => r.ttftMs).reduce((s, r) => s + r.ttftMs!, 0) / streamOn.filter((r) => r.ttftMs).length).toFixed(0)
  console.log(`\nSUMMARY: non-stream avg ${avg(streamOff)} tok/s | stream avg ${avg(streamOn)} tok/s | TTFT avg ${ttft} ms | ${ok.length}/${results.length} rounds ok`)
} else {
  console.log('\nSUMMARY: all rounds failed — pool state recorded in JSON (that is the verdict too)')
}
process.exit(0)
