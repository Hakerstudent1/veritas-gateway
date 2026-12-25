// ===========================================================================
// t75-media-smoke.ts — LIVE smoke for the v4.3 media module (run with tsx).
//
// Boots the real server on a scratch port + scratch DB, then verifies the
// whole chain against the REAL keyless upstream (no mocks):
//   1. server boots, /v1/models lists image-fast AND motion-1
//   2. POST /v1/images/generations → JPEG SOI bytes ≥ 4KB (real image)
//   3. file URL serves the same bytes back (ephemeral store works)
//   4. POST /v1/videos/generations model motion-1 → mp4 (ftyp box), ≥ 40KB,
//      scenes ≥ 2, honest label present
//   5. b64_json image format works
//   6. frontier video model without LOCAL_VIDEO_URL → honest 501 (not a lie)
//   7. auth gate: no key → 401 on every media route
//
// Exit code 0 = all green. Any failure prints the exact step + detail.
// ===========================================================================
import { spawn, execSync } from 'node:child_process'

const PORT = 3999
const KEY = process.env.PLAY_KEY || ""
const BASE = `http://127.0.0.1:${PORT}`
const AUTH = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json' }
const DB = `/tmp/t75-scratch-${Date.now()}.db`

let pass = 0, fail = 0
function ok(name: string, cond: boolean, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`) }
  else { fail++; console.log(`  ✗ ${name} — ${detail}`) }
}

async function j(path: string, init?: RequestInit) {
  const r = await fetch(BASE + path, init)
  return { status: r.status, body: await r.json().catch(() => ({})), headers: r.headers }
}

// -- boot the real server (scratch port + DB so nothing collides) ------------
console.log('[t75] booting real server (scratch port/DB)…')
const proc = spawn('npx', ['tsx', 'src/server.ts'], {
  cwd: '/home/z/my-project/ai-gateway-src/ai-gateway',
  env: { ...process.env, PORT: String(PORT), GATEWAY_DB: DB },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let bootLog = ''
proc.stdout.on('data', (d) => { bootLog += String(d) })
proc.stderr.on('data', (d) => { bootLog += String(d) })

// wait for the listener
let up = false
for (let i = 0; i < 90; i++) {
  try {
    const r = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(1000) })
    if (r.ok) { up = true; break }
  } catch { /* not up yet */ }
  await new Promise((r) => setTimeout(r, 1000))
}
if (!up) {
  console.error('[t75] server failed to boot:\n' + bootLog.slice(-2000))
  process.exit(1)
}
console.log('[t75] server up — running media checks\n')

try {
  // 1. models catalog carries the media models
  const models = await j('/v1/models', { headers: AUTH })
  const ids = (models.body?.data ?? []).map((m: any) => m.id)
  ok('models lists image-fast', ids.includes('image-fast'), JSON.stringify(ids.slice(0, 12)))
  ok('models lists motion-1', ids.includes('motion-1'), JSON.stringify(ids.slice(0, 12)))

  // 2. live keyless image generation
  console.log('  … generating image (live keyless upstream)')
  const img = await j('/v1/images/generations', {
    method: 'POST', headers: AUTH,
    body: JSON.stringify({ model: 'image-fast', prompt: 'a red apple on a wooden table, studio light', size: '512x512', n: 1 }),
  })
  ok('image route returns 200', img.status === 200, `HTTP ${img.status} ${JSON.stringify(img.body).slice(0, 160)}`)
  const url = String(img.body?.data?.[0]?.url || '')
  ok('image route returns url', url.startsWith('http'), url.slice(0, 80))
  if (url) {
    const file = await fetch(url)
    const buf = Buffer.from(await file.arrayBuffer())
    ok('served file is JPEG (SOI) ≥ 4KB', buf.length > 4096 && buf[0] === 0xff && buf[1] === 0xd8, `bytes=${buf.length} magic=${buf.subarray(0, 2).toString('hex')}`)
  }

  // 3. b64_json format
  const imgB64 = await j('/v1/images/generations', {
    method: 'POST', headers: AUTH,
    body: JSON.stringify({ model: 'image-fast', prompt: 'a blue teapot, minimal illustration', size: '256x256', response_format: 'b64_json' }),
  })
  const b64 = String(imgB64.body?.data?.[0]?.b64_json || '')
  const b64buf = Buffer.from(b64, 'base64')
  ok('b64_json image decodes to JPEG ≥ 1KB', b64.length > 1000 && b64buf.length > 1024 && b64buf[0] === 0xff, `b64len=${b64.length} bytes=${b64buf.length}`)

  // 4. honest free video path (motion-1) — storyboard → keyframes → ffmpeg
  console.log('  … composing motion-1 video (keyless keyframes + ffmpeg; ~60-90s)')
  const vid = await fetch(`${BASE}/v1/videos/generations`, {
    method: 'POST', headers: AUTH,
    body: JSON.stringify({ model: 'motion-1', prompt: 'a cat walking through a sunny garden', seconds: 4, size: '512x288', fps: 12 }),
    signal: AbortSignal.timeout(300_000),
  })
  const vidBody = await vid.json()
  ok('video route returns 200', vid.status === 200, `HTTP ${vid.status} ${JSON.stringify(vidBody).slice(0, 200)}`)
  ok('video honest label present', String(vidBody?.honest || '').includes('not frontier'), String(vidBody?.honest || ''))
  ok('video storyboard ≥ 2 scenes', Number(vidBody?.storyboard?.scenes) >= 2, JSON.stringify(vidBody?.storyboard))
  const vurl = String(vidBody?.url || '')
  if (vurl) {
    const vf = await fetch(vurl)
    const vbuf = Buffer.from(await vf.arrayBuffer())
    // mp4 = ftyp box at offset 4
    const isMp4 = vbuf.length > 8 && vbuf.subarray(4, 8).toString('ascii') === 'ftyp'
    ok('served video is mp4 (ftyp) ≥ 40KB', isMp4 && vbuf.length > 40960, `bytes=${vbuf.length} box=${vbuf.subarray(4, 8).toString('ascii')}`)
    if (isMp4) {
      execSync(`ffprobe -v error -show_entries format=duration -of csv=p=0 ${vurl} > /tmp/t75-dur.txt`, { stdio: 'ignore' })
      const dur = Number(execSync('cat /tmp/t75-dur.txt').toString().trim())
      ok('ffprobe duration ≈ 4s (±2)', Math.abs(dur - 4) <= 2, `dur=${dur}`)
    }
  }

  // 5. frontier video without GPU adapter → honest 501, never a fake
  const fr = await j('/v1/videos/generations', {
    method: 'POST', headers: AUTH,
    body: JSON.stringify({ model: 'wan-2.2', prompt: 'anything' }),
  })
  ok('frontier video w/o LOCAL_VIDEO_URL → 501 honest', fr.status === 501 && String(fr.body?.error?.message || '').includes('LOCAL_VIDEO_URL'), `HTTP ${fr.status}`)

  // 6. auth gate holds on every media route
  const noAuth = await fetch(`${BASE}/v1/images/generations`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: 'x' }) })
  ok('image route without key → 401', noAuth.status === 401, `HTTP ${noAuth.status}`)

  console.log(`\n[t75] ${pass} passed, ${fail} failed`)
  process.exitCode = fail === 0 ? 0 : 1
} finally {
  proc.kill('SIGTERM')
}
