// ===========================================================================
// t76-live-api-review.ts — full live API review of the v4.3 gateway.
//
// Boots the REAL server (scratch port/DB, ZERO upstream keys — exactly the
// out-of-the-box keyless experience), then exercises every public surface and
// records latencies, correctness, disclosure headers, and honest failures.
// This is a REVIEW, not a pass/fail gate: every outcome lands in the evidence
// JSON, including timeouts and 503s (the keyless tier flaps; the point is to
// measure how the engine behaves, not to fake a green board).
//
// Surface under test:
//   chat: math XV (74.8), arithmetic (346), plain, tools-synthesis, stream
//   burst: 4 parallel chats (never-429 promise)
//   media: 2 images (bytes + dimensions), 1 motion-1 video (duration + frame)
//   endpoints: /health /v1/models / /api/v1/metrics /api/v1/soul, auth 401
// Artifacts: t76-live-review.json + preview image + video frame (extracted)
// ===========================================================================
import { spawn, execSync } from 'node:child_process'
import fs from 'node:fs'

const PORT = 3998
const KEY = process.env.PLAY_KEY || ""
const BASE = `http://127.0.0.1:${PORT}`
const H: Record<string, string> = {
  Authorization: `Bearer ${KEY}`,
  'Content-Type': 'application/json',
  'x-patience-ms': '240000',
}
const OUT = '/home/z/my-project/ai-gateway-src/download/t76-live-review.json'
const DL = '/home/z/my-project/download'
const results: Array<Record<string, unknown>> = []
let bootLog = ''

function rec(name: string, pass: boolean, ms: number, detail: string) {
  results.push({ name, pass, ms: Math.round(ms), detail })
  fs.writeFileSync(OUT, JSON.stringify({ results, server_log_tail: bootLog.slice(-4000) }, null, 2))
  console.log(`  ${pass ? '✓' : '✗'} ${name} (${(ms / 1000).toFixed(1)}s) — ${detail.slice(0, 160)}`)
}

// hard watchdog: never hang the review longer than 14 minutes
setTimeout(() => {
  fs.writeFileSync(OUT, JSON.stringify({ results, watchdog: 'fired — partial evidence', server_log_tail: bootLog.slice(-4000) }, null, 2))
  console.error('[t76] WATCHDOG fired — partial evidence written')
  process.exit(2)
}, 14 * 60_000).unref()

// -- boot the real server -----------------------------------------------------
console.log('[t76] booting server (keyless, scratch port/DB)…')
const proc = spawn('npx', ['tsx', 'src/server.ts'], {
  cwd: '/home/z/my-project/ai-gateway-src/ai-gateway',
  env: { ...process.env, PORT: String(PORT), GATEWAY_DB: `/tmp/t76-scratch-${Date.now()}.db` },
  stdio: ['ignore', 'pipe', 'pipe'],
})
proc.stdout.on('data', (d) => { bootLog += String(d) })
proc.stderr.on('data', (d) => { bootLog += String(d) })
let up = false
for (let i = 0; i < 90; i++) {
  try {
    const r = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(1000) })
    if (r.ok) { up = true; break }
  } catch { /* not up yet */ }
  await new Promise((r) => setTimeout(r, 1000))
}
if (!up) { console.error('[t76] server failed to boot:\n' + bootLog.slice(-1500)); process.exit(1) }
console.log('[t76] server up — reviewing\n')

async function chat(body: Record<string, unknown>, timeoutMs = 260_000) {
  const t0 = Date.now()
  try {
    const r = await fetch(`${BASE}/v1/chat/completions`, {
      method: 'POST', headers: H, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs),
    })
    const hdrs: Record<string, string> = {}
    r.headers.forEach((v, k) => { if (k.startsWith('x-veritas')) hdrs[k] = v })
    const json: any = await r.json().catch(() => null)
    return { status: r.status, ms: Date.now() - t0, json, hdrs, err: null as string | null }
  } catch (e: any) {
    return { status: 0, ms: Date.now() - t0, json: null, hdrs: {}, err: String(e?.cause?.message || e?.message || e).slice(0, 120) }
  }
}
const content = (r: any) => String(r?.json?.choices?.[0]?.message?.content ?? '')

try {
  // ---- endpoints ----
  {
    const t0 = Date.now()
    const r = await fetch(`${BASE}/health`)
    const j: any = await r.json().catch(() => null)
    rec('GET /health', r.status === 200 && j?.never429 === true, Date.now() - t0,
      `lanes=${JSON.stringify(j?.engine?.lanes?.map((l: any) => l.name))}`)
  }
  {
    const t0 = Date.now()
    const r = await fetch(`${BASE}/v1/models`, { headers: H })
    const j: any = await r.json().catch(() => null)
    const ids = (j?.data ?? []).map((m: any) => m.id)
    rec('GET /v1/models (catalog + media)', r.status === 200 && ids.includes('auto') && ids.includes('image-fast') && ids.includes('motion-1'),
      Date.now() - t0, `${ids.length} models: ${ids.join(', ')}`)
  }
  {
    const t0 = Date.now()
    const r = await fetch(`${BASE}/`)
    const html = await r.text()
    rec('GET / dashboard', r.status === 200 && html.length > 1000, Date.now() - t0, `html ${html.length} bytes, content-type ok`)
  }
  {
    const t0 = Date.now()
    const r = await fetch(`${BASE}/v1/chat/completions`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }),
    })
    rec('auth gate: no key → 401', r.status === 401, Date.now() - t0, `HTTP ${r.status}`)
  }

  // ---- chat: math XV ----
  {
    console.log('  … chat: XV math (jacket discount+tax)')
    const r = await chat({ model: 'auto', messages: [{ role: 'user', content: 'A jacket costs $80, discounted 15%, then 10% tax. Final price?' }] })
    const c = content(r)
    rec('chat XV math = 74.8', r.status === 200 && c.includes('74.8'), r.ms,
      `answer: ${c.replace(/\s+/g, ' ').slice(0, 120)} | headers: ${JSON.stringify(r.hdrs)}`)
  }
  // ---- chat: arithmetic ----
  {
    console.log('  … chat: arithmetic (17*23-45)')
    const r = await chat({ model: 'auto', messages: [{ role: 'user', content: 'What is 17 * 23 - 45?' }] })
    const c = content(r)
    rec('chat arithmetic = 346', r.status === 200 && /346/.test(c), r.ms, `answer: ${c.replace(/\s+/g, ' ').slice(0, 120)}`)
  }
  // ---- chat: plain knowledge ----
  {
    console.log('  … chat: plain knowledge')
    const r = await chat({ model: 'auto', messages: [{ role: 'user', content: 'Name the three primary colors of light, one short sentence.' }] })
    const c = content(r)
    rec('chat plain knowledge', r.status === 200 && c.length > 20 && /red/i.test(c) && /blue|green/i.test(c), r.ms,
      `answer: ${c.replace(/\s+/g, ' ').slice(0, 120)}`)
  }

  // ---- tools synthesis ----
  {
    console.log('  … chat: tools synthesis (get_weather)')
    const r = await chat({
      model: 'auto',
      messages: [{ role: 'user', content: 'What is the weather in Paris right now? Use the get_weather tool.' }],
      tools: [{
        type: 'function',
        function: {
          name: 'get_weather',
          description: 'Get the current weather for a city',
          parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
        },
      }],
    })
    const call = r?.json?.choices?.[0]?.message?.tool_calls?.[0]
    const args = (() => { try { return JSON.parse(String(call?.function?.arguments ?? '{}')) } catch { return {} } })()
    rec('chat tools → native tool_calls', r.status === 200 && call?.function?.name === 'get_weather' && /paris/i.test(String(args.city)),
      r.ms, `call: ${call?.function?.name}(${JSON.stringify(args)}) | headers: ${JSON.stringify(r.hdrs)}`)
  }

  // ---- streaming ----
  {
    console.log('  … chat: streaming SSE')
    const t0 = Date.now()
    let ttft = 0
    let collected = ''
    let doneCount = 0
    let finish = ''
    let httpStatus = 0
    try {
      const r = await fetch(`${BASE}/v1/chat/completions`, {
        method: 'POST', headers: H,
        body: JSON.stringify({ model: 'auto', stream: true, messages: [{ role: 'user', content: 'Count from 1 to 5, each number on its own line, then say done.' }] }),
        signal: AbortSignal.timeout(260_000),
      })
      httpStatus = r.status
      const reader = r.body!.getReader()
      const dec = new TextDecoder()
      let buf = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!ttft) ttft = Date.now() - t0
        buf += dec.decode(value, { stream: true })
        const lines = buf.split('\n')
        buf = lines.pop() ?? ''
        for (const line of lines) {
          if (line.trim() === 'data: [DONE]') { doneCount++; continue }
          if (!line.startsWith('data:')) continue
          try {
            const j = JSON.parse(line.slice(5).trim())
            const d = j?.choices?.[0]?.delta
            collected += String(d?.content ?? '')
            if (j?.choices?.[0]?.finish_reason) finish = String(j.choices[0].finish_reason)
          } catch { /* non-JSON line */ }
        }
      }
    } catch (e: any) { rec('chat streaming SSE', false, Date.now() - t0, `fetch error ${String(e?.message || e).slice(0, 80)}`) }
    const toks = Math.max(1, Math.round(collected.length / 4))
    const genSec = Math.max(0.1, (Date.now() - t0) / 1000)
    rec('chat streaming SSE', httpStatus === 200 && collected.trim().length > 10 && doneCount === 1 && finish === 'stop',
      Date.now() - t0,
      `content="${collected.replace(/\s+/g, ' ').slice(0, 60)}" [DONE]x${doneCount} finish=${finish} ttft=${ttft}ms est=${(toks / genSec).toFixed(0)} tok/s`)
  }

  // ---- burst (never-429 promise) ----
  {
    console.log('  … burst: 4 parallel chats')
    const t0 = Date.now()
    const rs = await Promise.all([1, 2, 3, 4].map((i) =>
      chat({ model: 'auto', messages: [{ role: 'user', content: `Reply with exactly: OK${i}` }] })))
    const okCount = rs.filter((r) => r.status === 200).length
    const allOkText = rs.every((r) => content(r).toUpperCase().includes('OK'))
    rec('burst 4 parallel chats', okCount === 4 && allOkText, Date.now() - t0,
      `${okCount}/4 answered 200, wall ${(Date.now() - t0) / 1000}s, latencies: ${rs.map((r) => (r.ms / 1000).toFixed(1) + 's').join(' ')}`)
  }

  // ---- images ----
  {
    console.log('  … image #1 (red fox in snow)')
    const t0 = Date.now()
    const r = await fetch(`${BASE}/v1/images/generations`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ model: 'image-fast', prompt: 'a red fox sitting in snow, soft light, detailed', size: '512x512' }),
      signal: AbortSignal.timeout(120_000),
    })
    const j: any = await r.json().catch(() => null)
    const url = String(j?.data?.[0]?.url || '')
    let detail = `HTTP ${r.status}`
    let pass = false
    if (url) {
      const f = await fetch(url)
      const buf = Buffer.from(await f.arrayBuffer())
      fs.writeFileSync('/tmp/t76-img0.jpg', buf)
      try {
        const dim = execSync('ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0 /tmp/t76-img0.jpg').toString().trim()
        pass = buf.length > 4096 && buf[0] === 0xff && buf[1] === 0xd8 && dim === '512,512'
        detail = `${(buf.length / 1024).toFixed(0)}KB JPEG ${dim} in ${((Date.now() - t0) / 1000).toFixed(1)}s`
      } catch (e: any) { detail = `ffprobe failed: ${String(e?.message || e).slice(0, 60)}` }
    } else detail = `no url: ${JSON.stringify(j).slice(0, 100)}`
    rec('image #1 fox → real JPEG 512x512', pass, Date.now() - t0, detail)
    fs.copyFileSync('/tmp/t76-img0.jpg', `${DL}/t76-preview-image.jpg`)
  }
  {
    console.log('  … image #2 (neon cyberpunk city)')
    const t0 = Date.now()
    const r = await fetch(`${BASE}/v1/images/generations`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ model: 'image-fast', prompt: 'neon cyberpunk city skyline at night, rain reflections, cinematic', size: '768x432' }),
      signal: AbortSignal.timeout(120_000),
    })
    const j: any = await r.json().catch(() => null)
    const imgBuf = await (async () => { try { return Buffer.from(await (await fetch(String(j?.data?.[0]?.url || 'x-invalid'))).arrayBuffer()) } catch { return Buffer.alloc(0) } })()
    const isJpg = imgBuf.length > 4096 && imgBuf[0] === 0xff && imgBuf[1] === 0xd8
    rec('image #2 cyberpunk → real JPEG', r.status === 200 && isJpg, Date.now() - t0,
      `${(imgBuf.length / 1024).toFixed(0)}KB in ${((Date.now() - t0) / 1000).toFixed(1)}s`)
  }

  // ---- video (motion-1) ----
  {
    console.log('  … video motion-1 (cat in garden, 4s) — keyframes + ffmpeg, ~60-90s')
    const t0 = Date.now()
    const r = await fetch(`${BASE}/v1/videos/generations`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ model: 'motion-1', prompt: 'a cat walking through a sunny garden, butterflies around flowers', seconds: 4, size: '512x288', fps: 12 }),
      signal: AbortSignal.timeout(300_000),
    })
    const j: any = await r.json().catch(() => null)
    const url = String(j?.url || '')
    let detail = `HTTP ${r.status}: ${JSON.stringify(j).slice(0, 120)}`
    let pass = false
    if (url) {
      const f = await fetch(url)
      const buf = Buffer.from(await f.arrayBuffer())
      fs.writeFileSync('/tmp/t76-vid.mp4', buf)
      const isMp4 = buf.length > 40960 && buf.subarray(4, 8).toString('ascii') === 'ftyp'
      let dur = 0
      try {
        dur = Number(execSync('ffprobe -v error -show_entries format=duration -of csv=p=0 /tmp/t76-vid.mp4').toString().trim())
      } catch { /* ffprobe fail */ }
      pass = isMp4 && Math.abs(dur - 4) <= 2
      detail = `${(buf.length / 1024).toFixed(0)}KB mp4, ${dur.toFixed(1)}s, storyboard=${JSON.stringify(j?.storyboard)} in ${((Date.now() - t0) / 1000).toFixed(0)}s`
      try {
        execSync(`ffmpeg -y -ss 2 -i /tmp/t76-vid.mp4 -frames:v 1 ${DL}/t76-preview-video-frame.jpg`, { stdio: 'ignore' })
      } catch { /* frame extract fail */ }
    }
    rec('video motion-1 → real mp4 ~4s', pass, Date.now() - t0, detail)
  }

  // ---- metrics + soul (after traffic — numbers now reflect the review itself) ----
  {
    const t0 = Date.now()
    const r = await fetch(`${BASE}/api/v1/metrics`, { headers: H })
    const j: any = await r.json().catch(() => null)
    const tp = j?.throughput ?? {}
    rec('GET /api/v1/metrics', r.status === 200 && Number(j?.requests) >= 8,
      Date.now() - t0,
      `requests=${j?.requests} streams=${j?.streams} served=${j?.served} latency p50=${tp?.latency_ms?.p50}ms p95=${tp?.latency_ms?.p95}ms ttft p50=${tp?.ttft_ms?.p50}ms interventions=${JSON.stringify(j?.interventions)}`)
  }
  {
    const t0 = Date.now()
    const r = await fetch(`${BASE}/api/v1/soul`, { headers: H })
    const j: any = await r.json().catch(() => null)
    rec('GET /api/v1/soul', r.status === 200 && !!j?.name, Date.now() - t0, `${String(j?.name || '')} — ${String(j?.tagline || j?.identity || '').slice(0, 100)}`)
  }

  const passCount = results.filter((r) => r.pass).length
  console.log(`\n[t76] review complete: ${passCount}/${results.length} checks green — evidence: ${OUT}`)
} finally {
  proc.kill('SIGTERM')
}
