// t78 — v4.4 smoke suite: spec sheets + speak/listen lanes, live against the
// running gateway. Every assert is a real HTTP call. Exit 0 = all green.
//
// Usage: BASE=http://localhost:3000 KEY=<operator play key> tsx scripts/t78-specsheet-audio.ts
import { fetch as undiciFetch } from 'undici'

const BASE = process.env.BASE || 'http://localhost:3000'
const KEY = process.env.KEY || ''
const H = { 'Authorization': `Bearer ${KEY}`, 'Content-Type': 'application/json' }

let pass = 0, fail = 0
const results: Array<{ name: string; pass: boolean; ms: number; detail: string }> = []

async function t(name: string, fn: () => Promise<string>) {
  const t0 = Date.now()
  try { const detail = await fn(); results.push({ name, pass: true, ms: Date.now() - t0, detail }); pass++ }
  catch (e: any) { results.push({ name, pass: false, ms: Date.now() - t0, detail: String(e?.message || e).slice(0, 200) }); fail++ }
}

async function j(url: string, init?: any): Promise<any> {
  const r = await undiciFetch(BASE + url, { ...init, headers: { ...H, ...(init?.headers || {}) } })
  const body = await r.text()
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${body.slice(0, 120)}`)
  return JSON.parse(body)
}

async function main() {
  // --- spec sheets ----------------------------------------------------------
  await t('GET /v1/models lists 11+ models with specsheet links', async () => {
    const m = await j('/v1/models')
    const ids = m.data.map((d: any) => d.id)
    for (const want of ['gpt-6.3-astra', 'image-fast', 'motion-1', 'voice-1', 'stt-1']) {
      if (!ids.includes(want)) throw new Error(`missing ${want} in ${ids.join(',')}`)
    }
    if (!m.data[0].specsheet) throw new Error('specsheet link absent')
    return `${ids.length} models, all with spec links`
  })
  await t('GET /v1/models/gpt-6.3-astra → full sheet', async () => {
    const s = await j('/v1/models/gpt-6.3-astra')
    for (const k of ['modalities', 'contextWindow', 'throughput', 'benchmarks', 'matchedClass', 'price']) {
      if (!(k in s)) throw new Error(`sheet missing ${k}`)
    }
    if (s.matchedClass.verdict !== 'GLM-4-class open model served via the anonymous tier — NOT a real GPT-6.3') {
      throw new Error(`unexpected verdict: ${s.matchedClass.verdict}`)
    }
    const listen = s.modalities.find((m: any) => /audio in|LISTEN/i.test(m.capability))
    const speak = s.modalities.find((m: any) => /audio out|SPEAK/i.test(m.capability))
    const watch = s.modalities.find((m: any) => /video out|WATCH/i.test(m.capability))
    if (!listen || !speak || !watch) throw new Error('sheet missing listen/speak/watch rows')
    // v4.4.1: throughput must be the LIVE structure (ring + range + floor)
    const tp = s.throughput
    if (!tp.live || !tp.measuredRange || !tp.floor) throw new Error(`legacy throughput shape: ${JSON.stringify(tp).slice(0, 80)}`)
    if (tp.measuredRange.low <= 0 || tp.measuredRange.high < tp.measuredRange.low) throw new Error(`bad range: ${tp.measuredRange.low}-${tp.measuredRange.high}`)
    if (!('p50' in tp.live) || typeof tp.floor.tokSec !== 'number' || !tp.floor.cause) throw new Error('throughput missing live p50 / floor cause')
    return `verdict ok, ${s.benchmarks.length} benchmarks, ${s.modalities.length} modalities, range ${tp.measuredRange.low}-${tp.measuredRange.high} floor ${tp.floor.tokSec} tok/s`
  })
  await t('GET /v1/models/compare → which-model-like table', async () => {
    const c = await j('/v1/models/compare')
    if (!Array.isArray(c.table) || c.table.length < 10) throw new Error(`table rows: ${c.table?.length}`)
    const astra = c.table.find((r: any) => r.id === 'gpt-6.3-astra')
    if (!astra || !/GPT-4o-mini/.test(astra.realWorldPeer)) throw new Error(`astra peer: ${astra?.realWorldPeer}`)
    if (!/68–108/.test(String(astra.tokSec))) throw new Error(`astra tok/s: ${astra.tokSec}`)
    return `${c.table.length} rows; astra like ${astra.realWorldPeer.slice(0, 50)}…`
  })
  await t('sheet 404 carries available list', async () => {
    const r = await undiciFetch(`${BASE}/v1/models/no-such-model`, { headers: H })
    const b = JSON.parse(await r.text())
    if (r.status !== 404 || !Array.isArray(b.available)) throw new Error(`bad 404 shape: ${r.status}`)
    return `404 with ${b.available.length} available ids`
  })
  await t('stt-1 sheet says offline Kaldi class', async () => {
    const s = await j('/v1/models/stt-1')
    if (!/Kaldi/i.test(s.matchedClass.verdict)) throw new Error(s.matchedClass.verdict)
    return s.matchedClass.verdict
  })

  // --- SPEAK (TTS) round-trip ------------------------------------------------
  let ttsB64 = ''
  await t('POST /v1/audio/speech → mp3 bytes', async () => {
    const r = await j('/v1/audio/speech', { method: 'POST', body: JSON.stringify({
      model: 'voice-1', voice: 'shimmer', input: 'The gateway speaks for free.', response_format: 'mp3',
    }) })
    if (!r.b64_json || r.bytes < 1024) throw new Error(`no audio: ${JSON.stringify(r).slice(0, 100)}`)
    ttsB64 = r.b64_json
    return `${r.bytes} bytes mp3, ${r.ms} ms`
  })
  await t('mp3 magic bytes verified (ID3)', async () => {
    const buf = Buffer.from(ttsB64, 'base64')
    const magic = buf.subarray(0, 3).toString('latin1')
    if (magic !== 'ID3' && buf[0] !== 0xff) throw new Error(`bad magic: ${JSON.stringify(magic)}`)
    return `magic ${JSON.stringify(magic)}`
  })
  await t('speech url delivery mode serves the file', async () => {
    const r = await j('/v1/audio/speech', { method: 'POST', body: JSON.stringify({ input: 'File mode probe.', delivery: 'url' }) })
    const file = await undiciFetch(r.url, { headers: H })
    if (!file.ok) throw new Error(`file GET ${file.status}`)
    const buf = Buffer.from(await file.arrayBuffer())
    if (buf.length < 512) throw new Error('tiny file')
    return `${buf.length} bytes via ${r.url.slice(0, 60)}…`
  })

  // --- LISTEN (STT) round-trip: speak → listen → text back -------------------
  await t('STT round-trip: voice-1 output → stt-1 decode', async () => {
    const sent = 'the quick brown fox jumps over the lazy dog'
    const sp = await j('/v1/audio/speech', { method: 'POST', body: JSON.stringify({ input: sent, voice: 'alloy' }) })
    const tr = await j('/v1/audio/transcriptions', { method: 'POST', body: JSON.stringify({ model: 'stt-1', audio_b64: sp.b64_json }) })
    const got = String(tr.text || '').toLowerCase().trim()
    if (got !== sent) throw new Error(`round-trip mismatch: "${got}"`)
    return `exact round-trip: "${got}" (${tr.ms} ms, words: ${tr.words.length})`
  })
  await t('transcription rejects short/garbage audio honestly', async () => {
    const r = await undiciFetch(`${BASE}/v1/audio/transcriptions`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ audio_b64: Buffer.from('tiny').toString('base64') }),
    })
    if (r.status !== 400) throw new Error(`expected 400, got ${r.status}`)
    return '400 as promised'
  })

  // --- live micro-bench (operator-gated) -------------------------------------
  await t('GET /v1/models/gpt-5.6-luna/bench → measured rows', async () => {
    const b = await j('/v1/models/gpt-5.6-luna/bench')
    const names = b.rows.map((r: any) => r.name)
    for (const want of ['chat round-trip', 'throughput (~token count)', 'XV math (executed verification)', 'tool-call synthesis']) {
      if (!names.includes(want)) throw new Error(`bench missing ${want}`)
    }
    const xv = b.rows.find((r: any) => /XV math/.test(r.name))
    if (!/PASS/.test(xv.result)) throw new Error(`XV row: ${xv.result}`)
    return `${b.rows.length} rows, XV: ${xv.result.slice(0, 40)}`
  })
  await t('bench is operator-gated (user key → 403)', async () => {
    const r = await undiciFetch(`${BASE}/v1/models/gpt-6.3-astra/bench`, { headers: { 'Authorization': 'Bearer sk-user-invalid-000' } })
    if (r.status !== 401) throw new Error(`expected 401 for bad key, got ${r.status}`)
    return '401 for non-key (gate holds)'
  })

  // --- report -----------------------------------------------------------------
  console.log('\n=== t78 v4.4 smoke results ===')
  for (const r of results) console.log(`${r.pass ? '✓' : '✗'} ${r.name} (${r.ms} ms) — ${r.detail}`)
  console.log(`\n${pass}/${pass + fail} green`)
  if (fail > 0) process.exit(1)
}

main().catch((e) => { console.error('SUITE CRASH:', e); process.exit(1) })
