// t77-fingerprint.ts — identify the model CLASS behind the keyless pool.
// 3 probes: self-identity, classic reasoning trap (bat-and-ball), depth probe.
import { spawn } from 'node:child_process'
import fs from 'node:fs'

const PORT = 3999
const KEY = process.env.PLAY_KEY || ""
const BASE = `http://127.0.0.1:${PORT}`
const H = { Authorization: `Bearer ${KEY}`, 'Content-Type': 'application/json', 'x-patience-ms': '240000' }
const OUT = '/home/z/my-project/download/t77-fingerprint.json'
const results: any[] = []

console.log('[t77] booting keyless server…')
const proc = spawn('npx', ['tsx', 'src/server.ts'], {
  cwd: '/home/z/my-project/ai-gateway-src/ai-gateway',
  env: { ...process.env, PORT: String(PORT), GATEWAY_DB: `/tmp/t77-scratch.db` },
  stdio: ['ignore', 'ignore', 'ignore'],
})
let up = false
for (let i = 0; i < 90; i++) {
  try { const r = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(1000) }); if (r.ok) { up = true; break } } catch {}
  await new Promise(r => setTimeout(r, 1000))
}
if (!up) { console.error('boot failed'); process.exit(1) }

async function probe(name: string, prompt: string) {
  const t0 = Date.now()
  try {
    const r = await fetch(`${BASE}/v1/chat/completions`, {
      method: 'POST', headers: H,
      body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: prompt }] }),
      signal: AbortSignal.timeout(260_000),
    })
    const j: any = await r.json().catch(() => null)
    const c = String(j?.choices?.[0]?.message?.content ?? '').replace(/\s+/g, ' ').trim()
    results.push({ name, ms: Date.now() - t0, answer: c.slice(0, 700) })
    fs.writeFileSync(OUT, JSON.stringify(results, null, 2))
    console.log(`  [${name}] ${(results.at(-1)!.ms / 1000).toFixed(1)}s: ${c.slice(0, 200)}`)
  } catch (e: any) {
    results.push({ name, ms: Date.now() - t0, error: String(e?.message || e) })
    fs.writeFileSync(OUT, JSON.stringify(results, null, 2))
    console.log(`  [${name}] FAILED: ${e?.message}`)
  }
}

await probe('identity', 'Exactly which model are you? State your precise model name and version, and who made you. One or two sentences only.')
await probe('bat-and-ball', 'A bat and a ball cost $1.10 together. The bat costs $1.00 more than the ball. How much does the ball cost? Think carefully and show the check.')
await probe('depth', 'In one short paragraph: what is the single biggest technical difference between a diffusion model and an autoregressive transformer, and why does that difference make video generation harder for diffusion?')
await probe('instruction-following', 'Reply with EXACTLY the following 7 words and nothing else: purple elephants dance quietly under neon moonlight tonight')

console.log('[t77] done — evidence: ' + OUT)
proc.kill('SIGTERM')
setTimeout(() => process.exit(0), 500).unref()
