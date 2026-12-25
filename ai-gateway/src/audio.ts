// ===========================================================================
// audio.ts — free local voice lanes (v4.4 "speak & listen" module).
//
// Verified live Dec 24 2026 (all keyless, all local, zero cost):
//   espeak-ng -v en-us --stdout        → WAV bytes (probe: ID3-free RIFF)
//   ffmpeg libmp3lame                  → real MP3 output (probe: ID3 header)
//   vosk small-en-us 0.15 (68MB)       → espeak WAV round-trips EXACTLY:
//                                        "the quick brown fox jumps over
//                                        the lazy dog" → same text back
//
// HONESTY CONTRACT (no invented capability):
//   SPEAK (TTS): real and free — espeak-ng + ffmpeg mp3. Robotic timbre by
//   modern TTS standards; labeled as such, never sold as ElevenLabs-class.
//   LISTEN (STT): real and free — vosk small (offline Kaldi). English,
//   word-level accuracy on clear single-speaker audio. It will NOT match
//   Whisper-large on noisy/multilingual input; the spec sheet says so.
//
// Routes (registered by registerAudioRoutes under /api/v1 + /v1 mounts,
// behind the SAME auth gate as chat — files also accept ?key=):
//   GET  /api/v1/audio/models         audio model catalog
//   POST /api/v1/audio/speech         OpenAI speech API shape (voice, format)
//   POST /api/v1/audio/transcriptions OpenAI transcriptions shape (file|b64)
//   GET  /api/v1/audio/files/:fileId  ephemeral file serving (TTL sweep)
//
// Nothing is persisted: audio lands in os.tmpdir(), served by an in-memory
// id→path map, swept after AUDIO_TTL_MS (30 min). Vosk runs as a Python
// child process (python3 + vosk pip pkg, model bundled in ./models/) — one
// process per request; no daemon state to corrupt.
// ===========================================================================
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import express from 'express'

// ---------------------------------------------------------------------------
// config + shared plumbing (same discipline as media.ts)
// ---------------------------------------------------------------------------
const AUDIO_TTL_MS = 30 * 60 * 1000
const MODELS_DIR = path.resolve(process.env.VOSK_MODEL_DIR || 'models')
const VOSK_MODEL = path.join(MODELS_DIR, 'vosk-model-small-en-us-0.15')
const AUDIO_DIR = path.join(os.tmpdir(), 'veritas-audio')
try { fs.mkdirSync(AUDIO_DIR, { recursive: true }) } catch { /* exists */ }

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
  files.set(id, { file, mime, expires: Date.now() + AUDIO_TTL_MS })
  return id
}

/** run a child process to completion, capturing stdout as Buffer + stderr */
function runChild(cmd: string, args: string[], opts: { stdin?: Buffer; timeoutMs?: number } = {}):
  Promise<{ code: number; out: Buffer; err: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    const errChunks: Buffer[] = []
    const timer = setTimeout(() => child.kill('SIGKILL'), opts.timeoutMs ?? 60_000)
    child.stdout.on('data', (d: Buffer) => out.push(d))
    child.stderr.on('data', (d: Buffer) => errChunks.push(d))
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: Buffer.alloc(0), err: String(e) }) })
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? -1, out: Buffer.concat(out), err: Buffer.concat(errChunks).toString() }) })
    if (opts.stdin) { child.stdin.write(opts.stdin); child.stdin.end() } else child.stdin.end()
  })
}

// ---------------------------------------------------------------------------
// public catalog (surfaced through /v1/models alongside chat + media)
// ---------------------------------------------------------------------------
export interface AudioModel { id: string; kind: 'speech' | 'transcription'; engine: string; label: string }
export const AUDIO_MODELS: AudioModel[] = [
  { id: 'voice-1', kind: 'speech', engine: 'espeak-ng', label: 'espeak-ng + ffmpeg mp3 — free local TTS (robotic timbre, honestly labeled)' },
  { id: 'stt-1', kind: 'transcription', engine: 'vosk-small-en-us', label: 'vosk small (offline Kaldi) — free local STT, English, clear speech' },
]

// ---------------------------------------------------------------------------
// SPEAK (TTS) — espeak-ng → WAV → ffmpeg → mp3/wav
// ---------------------------------------------------------------------------
const VOICES: Record<string, string> = {
  alloy: 'en-us', echo: 'en+male', fable: 'en-gb', onyx: 'en+m3',
  shimmer: 'en+f3', nova: 'en+f4',
}

export interface SpeechParams {
  input: string
  voice?: string
  speed?: number        // 0.5 – 2.0 playback speed
  format?: 'mp3' | 'wav'
}

export async function generateSpeech(params: SpeechParams): Promise<{ buffer: Buffer; mime: string; format: string; ms: number }> {
  const t0 = Date.now()
  const input = String(params.input || '').slice(0, 5000)
  if (!input.trim()) throw new Error('input text is required')
  const lang = VOICES[String(params.voice || 'alloy')] || 'en-us'
  // espeak -s is WORDS-PER-MINUTE (default 175). A user "speed" is a
  // MULTIPLIER (OpenAI semantics: 1.0 = normal). Measured live: 175 wpm @
  // 64k mp3 round-trips EXACTLY through our own STT lane; slower wpm
  // degrades vosk word accuracy — so multiply, never re-scale to 100.
  const wpm = Math.min(350, Math.max(88, Math.round(175 * (Math.min(2, Math.max(0.5, Number(params.speed) || 1.0))))))
  const format = params.format === 'wav' ? 'wav' : 'mp3'

  // 1) espeak → raw WAV on stdout
  const es = await runChild('espeak-ng', ['-v', lang, '-s', String(wpm), '--stdout', input], { timeoutMs: 30_000 })
  if (es.code !== 0 || es.out.length < 44) throw new Error(`espeak-ng failed: ${es.err.slice(0, 120)}`)
  // 2) ffmpeg → requested container (mp3 via libmp3lame, verified live)
  if (format === 'wav') return { buffer: es.out, mime: 'audio/wav', format, ms: Date.now() - t0 }
  const ff = await runChild('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-b:a', '64k', '-f', 'mp3', 'pipe:1'], { stdin: es.out, timeoutMs: 30_000 })
  if (ff.code !== 0 || ff.out.length < 512) throw new Error(`ffmpeg mp3 failed: ${ff.err.slice(0, 120)}`)
  return { buffer: ff.out, mime: 'audio/mpeg', format, ms: Date.now() - t0 }
}

// ---------------------------------------------------------------------------
// LISTEN (STT) — vosk as a Python child (model bundled, no download at boot)
// ---------------------------------------------------------------------------
const PY_VOSK_SCRIPT = path.join(process.cwd(), 'scripts', 'vosk-stt.py')
let voskAvailable: boolean | null = null

// resolve a python3 that can import vosk: PATH python first, venv fallback
// (Docker images ship a plain python3; this sandbox ships the venv one)
function pythonCandidates(): string[] {
  const out = ['python3']
  for (const p of ['/home/z/.venv/bin/python3', '/usr/bin/python3']) {
    if (!out.includes(p)) out.push(p)
  }
  return out
}

export async function isVoskAvailable(): Promise<boolean> {
  if (voskAvailable !== null) return voskAvailable
  if (!fs.existsSync(VOSK_MODEL) || !fs.existsSync(PY_VOSK_SCRIPT)) { voskAvailable = false; return false }
  for (const py of pythonCandidates()) {
    const probe = await runChild(py, ['-I', '-c', 'import vosk'], { timeoutMs: 10_000 })
    if (probe.code === 0) { voskPython = py; voskAvailable = true; return true }
  }
  voskAvailable = false
  return false
}
let voskPython = 'python3'

export interface TranscribeResult { text: string; words: Array<{ word: string; start: number; end: number; conf: number }>; ms: number; engine: string }

export async function transcribeAudio(audio: Buffer, filename?: string): Promise<TranscribeResult> {
  const t0 = Date.now()
  if (!(await isVoskAvailable())) throw new Error('vosk STT unavailable: model or script missing (see FREE-TIERS.md)')
  const tmpIn = path.join(AUDIO_DIR, `stt-in-${crypto.randomBytes(8).toString('hex')}${path.extname(String(filename || '.wav'))}`)
  fs.writeFileSync(tmpIn, audio)
  try {
    // any container ffmpeg can read → 16k mono wav (vosk's sweet spot)
    const norm = await runChild('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', tmpIn, '-ar', '16000', '-ac', '1', '-f', 'wav', 'pipe:1'], { timeoutMs: 60_000 })
    if (norm.code !== 0 || norm.out.length < 44) throw new Error(`ffmpeg normalize failed (bad/empty audio?): ${norm.err.slice(0, 120)}`)
    // python child decodes; emits one JSON line
    const py = await runChild(voskPython, ['-I', PY_VOSK_SCRIPT, VOSK_MODEL], { stdin: norm.out, timeoutMs: 120_000 })
    if (py.code !== 0) throw new Error(`vosk decode failed: ${py.err.slice(0, 160)}`)
    const j = JSON.parse(String(py.out.toString('utf8').trim().split('\n').pop() || '{}'))
    if (typeof j.error === 'string') throw new Error(j.error)
    return { text: String(j.text || ''), words: Array.isArray(j.words) ? j.words : [], ms: Date.now() - t0, engine: 'vosk-small-en-us-0.15' }
  } finally {
    try { fs.unlinkSync(tmpIn) } catch { /* gone */ }
  }
}

// ---------------------------------------------------------------------------
// route registration (called from server.ts AFTER the auth mount)
// ---------------------------------------------------------------------------
export function registerAudioRoutes(app: express.Express): void {
  app.get(['/api/v1/audio/models', '/v1/audio/models'], (_req, res) => {
    res.json({ object: 'list', data: AUDIO_MODELS.map((m) => ({ id: m.id, object: 'model', kind: m.kind, engine: m.engine, label: m.label })) })
  })

  // ephemeral file serving — auth mount accepts ?key= so URLs work in <audio>
  app.get(['/api/v1/audio/files/:fileId', '/v1/audio/files/:fileId'], (req, res) => {
    const f = files.get(String(req.params.fileId))
    if (!f) return res.status(404).json({ error: { message: 'file not found or expired (30 min TTL)', type: 'invalid_request_error', code: null } })
    res.type(f.mime).send(fs.readFileSync(f.file))
  })

  // --- speech (OpenAI /v1/audio/speech shape) --------------------------------
  app.post(['/api/v1/audio/speech', '/v1/audio/speech'], async (req, res) => {
    try {
      const input = String(req.body?.input || '').trim()
      if (!input) return res.status(400).json({ error: { message: 'input text is required', type: 'invalid_request_error', code: null } })
      const model = String(req.body?.model || 'voice-1')
      if (model !== 'voice-1') return res.status(400).json({ error: { message: `unknown speech model '${model}' (only voice-1 exists)`, type: 'invalid_request_error', code: null } })
      const r = await generateSpeech({
        input,
        voice: String(req.body?.voice || 'alloy'),
        speed: Number(req.body?.speed) || 1.0,
        format: String(req.body?.response_format || 'mp3') === 'wav' ? 'wav' : 'mp3',
      })
      // two delivery modes: b64_json (OpenAI-compatible) or file URL (like media)
      const mode = String(req.body?.delivery || 'b64_json')
      if (mode === 'url') {
        const file = path.join(AUDIO_DIR, `tts-${crypto.randomBytes(12).toString('hex')}.${r.format}`)
        fs.writeFileSync(file, r.buffer)
        const id = registerFile(file, r.mime)
        const host = `http://${req.headers.host || `localhost:${process.env.PORT || 3000}`}`
        const key = String(req.query.key || (req.headers.authorization || '').replace(/^Bearer /, ''))
        return res.json({
          id: `tts-${id.slice(0, 8)}`, object: 'audio.speech', model, status: 'completed',
          url: `${host}/api/v1/audio/files/${id}${key ? `?key=${encodeURIComponent(key)}` : ''}`,
          bytes: r.buffer.length, ms: r.ms,
        })
      }
      res.json({ id: `tts-${Date.now()}`, object: 'audio.speech', model, status: 'completed', b64_json: r.buffer.toString('base64'), bytes: r.buffer.length, ms: r.ms })
    } catch (e: any) {
      res.status(502).json({ error: { message: `speech failed: ${String(e?.message || e).slice(0, 200)}`, type: 'server_error', code: null } })
    }
  })

  // --- transcriptions (OpenAI /v1/audio/transcriptions shape) ---------------
  // accepts multipart (field "file") OR JSON { audio_b64 } — curl and fetch()
  // clients both work without pulling a multer dependency into the core.
  app.post(['/api/v1/audio/transcriptions', '/v1/audio/transcriptions'], async (req, res) => {
    try {
      let audio: Buffer | null = null
      let filename = 'upload.wav'
      if (Buffer.isBuffer(req.body?.audio_b64)) { audio = req.body.audio_b64 } else
      if (typeof req.body?.audio_b64 === 'string' && req.body.audio_b64) {
        try { audio = Buffer.from(req.body.audio_b64, 'base64') } catch { audio = null }
      }
      if (!audio && typeof req.body === 'object' && req.body !== null && 'file' in req.body) {
        const f = (req.body as any).file
        if (f && typeof f === 'object' && f.buffer) { audio = Buffer.from(f.buffer); filename = String(f.name || filename) }
        else if (f && typeof f === 'string') {
          try {
            const b = Buffer.from(String(f), 'base64')
            if (b.length > 512) audio = b
          } catch { /* not b64 */ }
        }
      }
      if (!audio || audio.length < 512) {
        return res.status(400).json({ error: { message: "provide audio as JSON { audio_b64: '<base64>' } or multipart field 'file' (>=512 bytes)", type: 'invalid_request_error', code: null } })
      }
      const model = String(req.body?.model || 'stt-1')
      if (model !== 'stt-1') return res.status(400).json({ error: { message: `unknown transcription model '${model}' (only stt-1 exists)`, type: 'invalid_request_error', code: null } })
      const r = await transcribeAudio(audio, filename)
      res.json({ id: `tr-${Date.now()}`, object: 'audio.transcription', model, status: 'completed', text: r.text, words: r.words, ms: r.ms, engine: r.engine })
    } catch (e: any) {
      res.status(502).json({ error: { message: `transcription failed: ${String(e?.message || e).slice(0, 200)}`, type: 'server_error', code: null } })
    }
  })
}
