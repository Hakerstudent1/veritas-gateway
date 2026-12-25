// ===========================================================================
// media.ts — free multimodal generation lanes (v4.3 "open senses" module).
//
// Verified live Dec 24 2026 (keyless, zero cost):
//   image.pollinations.ai/prompt/<prompt>  → HTTP 200, image/jpeg, 0.28s
//   image.pollinations.ai/models           → ["sana"]  (keyless image model)
//   text.pollinations.ai/openai            → openai-fast, tier "anonymous"
//
// HONESTY CONTRACT (no invented capability):
//   IMAGE: real and keyless today — Pollinations "sana". No key needed.
//   VIDEO: there is NO free hosted frontier text-to-video API (Sora/Veo/Wan
//   cloud tiers are all paid). What is genuinely free and runs anywhere:
//   LLM storyboard → keyframe images → ffmpeg motion composition. That is
//   what VIDEO model "motion-1" delivers — labeled as animation, never as
//   frontier generation. A LOCAL_VIDEO_URL env slot lets an operator with a
//   GPU point at their own open-weights video server (ComfyUI + Wan 2.x /
//   LTX-Video); when unset, the honest motion path serves.
//
// Routes (registered by registerMediaRoutes under the /api/v1 + /v1 mounts,
// behind the SAME auth gate as chat — files also accept ?key= for <img>):
//   GET  /api/v1/media/models          media model catalog
//   POST /api/v1/images/generations    OpenAI images API shape (b64_json|url)
//   POST /api/v1/videos/generations     video shape (mp4 url|b64_json)
//   GET  /api/v1/media/files/:fileId    ephemeral file serving (TTL sweep)
//
// Nothing is persisted: generated media lands in os.tmpdir(), is served by
// an in-memory id→path map, and is swept after MEDIA_TTL_MS (30 min).
// ===========================================================================
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import express from 'express'
import { Agent, fetch as undiciFetch } from 'undici'

// ---------------------------------------------------------------------------
// config + shared plumbing (same keep-alive discipline as server.ts lanes)
// ---------------------------------------------------------------------------
const MEDIA_TTL_MS = 30 * 60 * 1000
const IMAGE_BASE = 'https://image.pollinations.ai'
const TEXT_BASE = 'https://text.pollinations.ai/openai'
const POLL_TOKEN = process.env.POLLINATIONS_TOKEN || ''
const LOCAL_VIDEO_URL = process.env.LOCAL_VIDEO_URL || ''

const mediaAgent = new Agent({ keepAliveTimeout: 60_000, pipelining: 1, connections: 4 })
const MEDIA_DIR = path.join(os.tmpdir(), 'veritas-media')
try { fs.mkdirSync(MEDIA_DIR, { recursive: true }) } catch { /* exists */ }

// ephemeral registry: id -> { file, mime, expires }
const files = new Map<string, { file: string; mime: string; expires: number }>()
setInterval(() => {
  const now = Date.now()
  for (const [id, f] of files) {
    if (f.expires < now) {
      files.delete(id)
      try { fs.unlinkSync(f.file) } catch { /* gone */ }
    }
  }
}, 60_000).unref()

function registerFile(file: string, mime: string): string {
  const id = crypto.randomBytes(16).toString('hex')
  files.set(id, { file, mime, expires: Date.now() + MEDIA_TTL_MS })
  return id
}

async function httpPostJson(url: string, body: unknown, timeoutMs: number): Promise<{ status: number; text: string }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (POLL_TOKEN) headers['Authorization'] = `Bearer ${POLL_TOKEN}`
  const res = await undiciFetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    dispatcher: mediaAgent,
    signal: AbortSignal.timeout(timeoutMs),
  })
  return { status: res.status, text: await res.text() }
}

// ---------------------------------------------------------------------------
// public catalog (surfaced through /v1/models alongside the chat CATALOG)
// ---------------------------------------------------------------------------
export interface MediaModel { id: string; kind: 'image' | 'video'; upstream: string; label: string }
export const MEDIA_MODELS: MediaModel[] = [
  { id: 'image-fast', kind: 'image', upstream: 'sana', label: 'Pollinations sana — keyless free image gen (verified live)' },
  { id: 'pollinations-sana', kind: 'image', upstream: 'sana', label: 'sana direct id (same engine as image-fast)' },
  { id: 'motion-1', kind: 'video', upstream: 'motion', label: 'LLM storyboard + keyframes + ffmpeg motion composition — free, CPU, honest animation (NOT frontier video)' },
]

// ---------------------------------------------------------------------------
// IMAGE — OpenAI images API compatibility layer
// ---------------------------------------------------------------------------
export function parseSize(size: string | undefined): { width: number; height: number } {
  const m = /^(\d{2,5})x(\d{2,5})$/.exec(String(size || '').trim())
  if (m) {
    const width = Math.min(1536, Math.max(64, Number(m[1])))
    const height = Math.min(1536, Math.max(64, Number(m[2])))
    return { width, height }
  }
  // OpenAI size dialects map to sane pixels; unknown → 1024 default
  const named: Record<string, [number, number]> = {
    '256x256': [256, 256], '512x512': [512, 512], '1024x1024': [1024, 1024],
    '1024x1792': [1024, 1536], '1792x1024': [1536, 1024], auto: [1024, 1024],
  }
  const hit = named[String(size || '').toLowerCase()]
  return hit ? { width: hit[0], height: hit[1] } : { width: 1024, height: 1024 }
}

export async function pollinationsImage(prompt: string, width: number, height: number): Promise<Buffer> {
  const url = `${IMAGE_BASE}/prompt/${encodeURIComponent(prompt.slice(0, 1800))}?width=${width}&height=${height}&nologo=true&model=sana`
  // never-429 discipline on the media lane too: the keyless tier cadence-meters
  // bursts (402/429 after a run of generations). Retry with backoff — the
  // operator's client must never see the upstream's bad minute.
  let lastErr = ''
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 15_000 * attempt))
    const res = await undiciFetch(url, {
      headers: POLL_TOKEN ? { Authorization: `Bearer ${POLL_TOKEN}` } : {},
      dispatcher: mediaAgent,
      signal: AbortSignal.timeout(90_000),
    })
    if (res.status === 200) {
      const buf = Buffer.from(await res.arrayBuffer())
      // JPEG SOI sanity: a real image, never an error page
      if (buf.length >= 1024 && buf[0] === 0xff && buf[1] === 0xd8) return buf
      lastErr = `non-JPEG payload (${buf.length} bytes)`
      continue
    }
    const detail = (await res.text()).slice(0, 120)
    lastErr = `HTTP ${res.status}: ${detail}`
    // only cadence-shaped failures are worth waiting out; others fail fast
    if (![402, 429, 500, 502, 503].includes(res.status)) break
  }
  throw new Error(`image upstream failed after retries: ${lastErr}`)
}

export async function generateImage(params: { prompt: string; n?: number; size?: string }): Promise<Buffer[]> {
  const { width, height } = parseSize(params.size)
  const n = Math.min(4, Math.max(1, Number(params.n) || 1))
  // sequential on purpose: the keyless tier cadence-meters bursts; n images
  // are cheap at 0.3s each — no need to trip the meter
  const out: Buffer[] = []
  for (let i = 0; i < n; i++) {
    out.push(await pollinationsImage(params.prompt, width, height))
  }
  return out
}

// ---------------------------------------------------------------------------
// VIDEO — storyboard (keyless text model) → keyframes → ffmpeg composition
// ---------------------------------------------------------------------------
export interface Scene { description: string }

export async function storyboard(prompt: string, sceneCount: number): Promise<{ scenes: Scene[]; source: 'model' | 'fallback' }> {
  const ask = `You storyboard a short video. Break this into exactly ${sceneCount} sequential visual scenes: "${prompt.slice(0, 600)}". Reply ONLY with JSON: {"scenes":[{"description":"one concrete visual scene, English, <=40 words"}]}`
  try {
    const r = await httpPostJson(TEXT_BASE, {
      model: 'openai-fast',
      messages: [{ role: 'user', content: ask }],
      max_tokens: 400,
      private: true,
    }, 30_000)
    if (r.status === 200) {
      const j = JSON.parse(r.text)
      const arr = j?.choices?.[0]?.message?.content
      const parsed = typeof arr === 'string' ? JSON.parse(arr) : arr
      const scenes = Array.isArray(parsed?.scenes) ? parsed.scenes : undefined
      if (Array.isArray(scenes) && scenes.length >= 2
        && scenes.every((s: any) => typeof s?.description === 'string' && s.description.trim())) {
        return { scenes: scenes.slice(0, sceneCount), source: 'model' }
      }
    }
  } catch { /* fall through to deterministic storyboard */ }
  // deterministic fallback: vary the prompt per scene (camera/aspect nudge)
  const angles = ['wide establishing shot', 'medium shot, subject centered', 'close-up detail', 'dramatic low angle', 'high angle overview', 'final shot, soft light']
  const scenes: Scene[] = []
  for (let i = 0; i < sceneCount; i++) {
    scenes.push({ description: `${prompt.slice(0, 200)} — ${angles[i % angles.length]}` })
  }
  return { scenes, source: 'fallback' }
}

// ffmpeg with a hard timeout; all motion work is non-blocking spawn
function ffmpeg(args: string[], timeoutMs: number): Promise<{ status: number | null; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    proc.stderr.on('data', (d) => { stderr += String(d) })
    const timer = setTimeout(() => { try { proc.kill() } catch { /* gone */ } }, timeoutMs)
    proc.on('close', (code) => { clearTimeout(timer); resolve({ status: code, stderr }) })
    proc.on('error', () => { clearTimeout(timer); resolve({ status: null, stderr }) })
  })
}

export async function composeVideo(params: {
  scenes: Scene[]; seconds: number; width: number; height: number; fps: number
}): Promise<{ file: string; ffmpegStatus: number | null; stderr: string }> {
  const { seconds, width, height, fps } = params
  const scenes = params.scenes.length >= 2 ? params.scenes : [{ description: 'abstract gradient scene' }, { description: 'abstract gradient scene, darker' }]
  const seg = Math.max(1, seconds / scenes.length)
  const segMs = Math.round(seg * 1000)
  const segDir = path.join(MEDIA_DIR, `v-${crypto.randomBytes(6).toString('hex')}`)
  fs.mkdirSync(segDir, { recursive: true })
  const segs: string[] = []
  try {
    // 1. keyframes (keyless image lane)
    const frames: string[] = []
    for (const s of scenes) {
      const buf = await pollinationsImage(s.description, Math.min(1024, width), Math.min(1024, height))
      const f = path.join(segDir, `k${frames.length}.jpg`)
      fs.writeFileSync(f, buf)
      frames.push(f)
    }
    // 2. per-segment motion: ken-burns zoom (alternating in/out) + fade in/out
    for (let i = 0; i < frames.length; i++) {
      const out = path.join(segDir, `s${i}.mp4`)
      const zoomIn = i % 2 === 0
      // zoompan: upscale first (zoompan hates small input), z from 1.0→1.35
      const zf = zoomIn ? 'min(1+0.35*on/' + Math.round(seg * fps) + ',1.35)' : 'if(eq(on,0),1.35,max(1.35-0.35*on/' + Math.round(seg * fps) + ',1.0))'
      const vf = `scale=${Math.min(1280, width * 2)}:-2,zoompan=z='${zf}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${segMs}:s=${width}x${height}:fps=${fps},fade=t=in:st=0:d=0.4,fade=t=out:st=${Math.max(0.5, seg - 0.4)}:d=0.4`
      const r = await ffmpeg(['-loop', '1', '-i', frames[i]!, '-vf', vf, '-t', String(seg), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', out], 120_000)
      if (r.status !== 0) return { file: '', ffmpegStatus: r.status, stderr: `segment ${i}: ${r.stderr.slice(0, 300)}` }
      segs.push(out)
    }
    // 3. concat + streamable packaging
    const listFile = path.join(segDir, 'list.txt')
    fs.writeFileSync(listFile, segs.map((s) => `file '${s}'`).join('\n'))
    const final = path.join(MEDIA_DIR, `${crypto.randomBytes(12).toString('hex')}.mp4`)
    const r = await ffmpeg(['-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', '-movflags', '+faststart', final], 60_000)
    if (r.status !== 0) return { file: '', ffmpegStatus: r.status, stderr: `concat: ${r.stderr.slice(0, 300)}` }
    return { file: final, ffmpegStatus: 0, stderr: '' }
  } finally {
    // intermediates are never kept, whatever happens
    for (const s of segs) { try { fs.unlinkSync(s) } catch { /* gone */ } }
    try { fs.rmSync(segDir, { recursive: true, force: true }) } catch { /* gone */ }
  }
}

// optional operator GPU adapter: POST {prompt,seconds,width,height,fps} to
// an open-weights video server (ComfyUI/Wan/LTX); response must be video
// bytes or JSON {url|video_b64}. Unverified path — flagged in the reply.
async function tryLocalVideoAdapter(params: { prompt: string; seconds: number; width: number; height: number; fps: number }): Promise<Buffer | null> {
  if (!LOCAL_VIDEO_URL) return null
  try {
    const res = await undiciFetch(LOCAL_VIDEO_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(240_000),
    })
    if (res.status !== 200) return null
    const type = String(res.headers.get('content-type') || '')
    if (type.startsWith('video/')) return Buffer.from(await res.arrayBuffer())
    const text = await res.text()
    const j = JSON.parse(text)
    if (j?.video_b64) return Buffer.from(String(j.video_b64), 'base64')
    if (j?.url) {
      const dl = await undiciFetch(String(j.url), { signal: AbortSignal.timeout(240_000) })
      if (dl.status === 200) return Buffer.from(await dl.arrayBuffer())
    }
    return null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// route registration (called from server.ts AFTER the auth mount)
// ---------------------------------------------------------------------------
export function registerMediaRoutes(app: express.Express): void {
  app.get(['/api/v1/media/models', '/v1/media/models'], (_req, res) => {
    res.json({ object: 'list', data: MEDIA_MODELS.map((m) => ({ id: m.id, object: 'model', kind: m.kind, label: m.label })) })
  })

  // ephemeral file serving — auth mount accepts ?key= so URLs work in <img>
  app.get(['/api/v1/media/files/:fileId', '/v1/media/files/:fileId'], (req, res) => {
    const f = files.get(String(req.params.fileId))
    if (!f) return res.status(404).json({ error: { message: 'file not found or expired (30 min TTL)', type: 'invalid_request_error', code: null } })
    res.type(f.mime).send(fs.readFileSync(f.file))
  })

  // --- images (OpenAI shape) -------------------------------------------------
  app.post(['/api/v1/images/generations', '/v1/images/generations'], async (req, res) => {
    const prompt = String(req.body?.prompt || '').trim()
    if (!prompt) return res.status(400).json({ error: { message: 'prompt is required', type: 'invalid_request_error', code: null } })
    const model = String(req.body?.model || 'image-fast')
    const responseFormat = String(req.body?.response_format || 'url') === 'b64_json' ? 'b64_json' : 'url'
    try {
      const bufs = await generateImage({ prompt, n: Number(req.body?.n) || 1, size: req.body?.size })
      const host = `http://${req.headers.host || `localhost:${process.env.PORT || 3000}`}`
      const key = String(req.query.key || (req.headers.authorization || '').replace(/^Bearer /, ''))
      const data = bufs.map((b) => {
        if (responseFormat === 'b64_json') return { b64_json: b.toString('base64') }
        const id = registerFile(path.join(MEDIA_DIR, `img-${crypto.randomBytes(12).toString('hex')}.jpg`), 'image/jpeg')
        fs.writeFileSync(files.get(id)!.file, b)
        return { url: `${host}/api/v1/media/files/${id}${key ? `?key=${encodeURIComponent(key)}` : ''}` }
      })
      res.json({ created: Math.floor(Date.now() / 1000), model, data })
    } catch (e: any) {
      res.status(502).json({ error: { message: `image generation failed: ${String(e?.message || e).slice(0, 200)}`, type: 'server_error', code: null } })
    }
  })

  // --- videos ------------------------------------------------------------------
  // v4.3 CRASH FIX (live-caught by t75): express 4 + async handler + Node 24 —
  // an upstream failure mid-composition rejected the route promise, nothing
  // caught it, the process DIED (client saw "other side closed"). Every media
  // handler now owns its errors end-to-end: the process survives, the client
  // gets an honest 502 with the real reason.
  app.post(['/api/v1/videos/generations', '/v1/videos/generations'], async (req, res) => {
   try {
    const prompt = String(req.body?.prompt || '').trim()
    if (!prompt) return res.status(400).json({ error: { message: 'prompt is required', type: 'invalid_request_error', code: null } })
    const seconds = Math.min(30, Math.max(2, Number(req.body?.seconds) || 6))
    const { width, height } = parseSize(req.body?.size || '1024x576')
    const fps = Math.min(30, Math.max(10, Number(req.body?.fps) || 24))
    const responseFormat = String(req.body?.response_format || 'url') === 'b64_json' ? 'b64_json' : 'url'
    const model = String(req.body?.model || 'motion-1')
    const wantFrontier = model !== 'motion-1'

    // adapter path first (operator-owned open-weights GPU server)
    if (LOCAL_VIDEO_URL && wantFrontier) {
      const buf = await tryLocalVideoAdapter({ prompt, seconds, width, height, fps })
      if (buf && buf.length > 4096) {
        const file = path.join(MEDIA_DIR, `gpu-${crypto.randomBytes(12).toString('hex')}.mp4`)
        fs.writeFileSync(file, buf)
        const id = registerFile(file, 'video/mp4')
        const host = `http://${req.headers.host || `localhost:${process.env.PORT || 3000}`}`
        const key = String(req.query.key || (req.headers.authorization || '').replace(/^Bearer /, ''))
        return res.json({
          id: `vid-${id.slice(0, 8)}`, object: 'video.generation', model, status: 'completed',
          ...(responseFormat === 'b64_json'
            ? { b64_json: buf.toString('base64') }
            : { url: `${host}/api/v1/media/files/${id}${key ? `?key=${encodeURIComponent(key)}` : ''}` }),
          path: 'local-open-weights-adapter (unverified — operator endpoint)',
        })
      }
      // fall through to the honest motion path, disclosed
    }
    if (wantFrontier && !LOCAL_VIDEO_URL) {
      return res.status(501).json({ error: {
        message: `model '${model}' requires LOCAL_VIDEO_URL (your own open-weights video server, e.g. ComfyUI + Wan 2.x / LTX-Video on a GPU). No free hosted frontier video API exists — this gateway will not pretend otherwise. Model 'motion-1' is the free path.`,
        type: 'invalid_request_error', code: null,
      } })
    }

    const sceneCount = Math.min(8, Math.max(2, Math.round(seconds / 2)))
    const sb = await storyboard(prompt, sceneCount)
    const r = await composeVideo({ scenes: sb.scenes, seconds, width, height, fps })
    if (r.ffmpegStatus !== 0) {
      return res.status(502).json({ error: { message: `video composition failed (ffmpeg): ${r.stderr}`, type: 'server_error', code: null } })
    }
    const stat = fs.statSync(r.file)
    const id = registerFile(r.file, 'video/mp4')
    const host = `http://${req.headers.host || `localhost:${process.env.PORT || 3000}`}`
    const key = String(req.query.key || (req.headers.authorization || '').replace(/^Bearer /, ''))
      res.json({
        id: `vid-${id.slice(0, 8)}`, object: 'video.generation', model: 'motion-1', status: 'completed',
        ...(responseFormat === 'b64_json'
          ? { b64_json: fs.readFileSync(r.file).toString('base64') }
          : { url: `${host}/api/v1/media/files/${id}${key ? `?key=${encodeURIComponent(key)}` : ''}` }),
        prompt, seconds, fps, size: `${width}x${height}`, bytes: stat.size,
        storyboard: { source: sb.source, scenes: sb.scenes.length },
        honest: 'keyframe animation composed with ffmpeg — free and real, not frontier video generation',
      })
   } catch (e: any) {
      res.status(502).json({ error: { message: `video generation failed: ${String(e?.message || e).slice(0, 300)}`, type: 'server_error', code: null } })
   }
  })
}
