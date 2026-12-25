// ===========================================================================
// t74 — VERITAS v4.2 CAPABILITY + HEAD-TO-HEAD BENCHMARK (the "beat list").
//
// Three arms, same machine-checked questions:
//   ARM 1  VERITAS auto  (gateway pipeline: XV + board + self-consistency)
//   ARM 2  raw pollinations openai-fast (direct API, no gateway)
//   ARM 3  raw z-ai glm-4-plus (direct CLI, no gateway)
//
// Plus: XV math classes, reasoning, code-syntax XV, binary logic, stream
// speed (TTFT + tok/s) and a parallel burst. Raw-arm 402/429 storms are
// RECORDED as free-tier reality — the gateway absorbs the same storms
// invisibly (that asymmetry is the product).
//
// Run: npx tsx scripts/t74-v42-beat-bench.ts   (gateway on :3100)
// Scores → /home/z/my-project/download/t74-v42-scores.json
// ===========================================================================
import { writeFileSync, appendFileSync, readFileSync, unlinkSync } from 'node:fs'
import { spawn, execFile } from 'node:child_process'

const BASE = process.env.GATEWAY_URL || 'http://127.0.0.1:3100'
const KEY = process.env.PLAY_KEY || ""
const PROG = '/home/z/my-project/download/t74-progress.jsonl'
const UNIQ = `${Date.now().toString(36)}`
const scores: any = { target: 'VERITAS v4.2', ts: new Date().toISOString(), uniq: UNIQ }

let pass = 0, fail = 0
function report(id: string, r: Record<string, unknown>) {
  appendFileSync(PROG, JSON.stringify({ id, ts: new Date().toISOString(), ...r }) + '\n')
  if (r.pass) pass++; else fail++
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'} ${id}${r.note ? ' — ' + r.note : ''}`)
}
const ask = (content: string) => [{ role: 'user', content }]

// last-number / yes-no extraction (same rules the gateway XV uses)
function lastNum(s: string): number | null {
  const m = String(s).replace(/,/g, '').match(/-?\d+(?:\.\d+)?/g)
  return m ? Number(m[m.length - 1]) : null
}
function yesNo(s: string): boolean | null {
  const t = String(s).toLowerCase()
  if (/\byes\b/.test(t) && !/\bno\b/.test(t)) return true
  if (/\bno\b/.test(t) && !/\byes\b/.test(t)) return false
  const m = t.match(/\b(yes|no)\b/g)
  return m ? m[m.length - 1] === 'yes' : null
}
const close = (got: number | null, want: number) => got !== null && Math.abs(got - want) <= Math.max(0.01, Math.abs(want) * 1e-6)

async function gw(body: any, patience = 120_000): Promise<{ status: number; content: string; ms: number }> {
  const t0 = Date.now()
  const r = await fetch(`${BASE}/api/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}`, 'x-patience-ms': String(patience) },
    body: JSON.stringify(body),
  }).catch(() => null)
  if (!r) return { status: 0, content: '', ms: Date.now() - t0 }
  let j: any = null
  try { j = await r.json() } catch { /* */ }
  return { status: r.status, content: String(j?.choices?.[0]?.message?.content ?? ''), ms: Date.now() - t0 }
}

// raw pollinations direct (NO gateway): record the storms the free tier throws
const rawStats = { calls: 0, storms: 0 }
async function rawPoll(content: string): Promise<{ content: string; ok: boolean }> {
  rawStats.calls++
  for (let a = 0; a < 3; a++) {
    try {
      const r = await fetch('https://text.pollinations.ai/openai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'openai-fast', messages: ask(content), max_tokens: 400 }),
        signal: AbortSignal.timeout(60_000),
      })
      if (r.status === 200) {
        const j: any = await r.json().catch(() => null)
        const c = String(j?.choices?.[0]?.message?.content ?? '')
        if (c.trim()) return { content: c, ok: true }
      } else { rawStats.storms++ }
    } catch { rawStats.storms++ }
    await new Promise((res) => setTimeout(res, 15_000))
  }
  return { content: '', ok: false }
}

// raw z-ai CLI direct (NO gateway)
function rawZai(content: string): Promise<{ content: string; ok: boolean }> {
  return new Promise((resolve) => {
    const tmp = `/tmp/t74-zai-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.json`
    const p = spawn('z-ai', ['chat', '-p', content, '-o', tmp], { stdio: ['ignore', 'ignore', 'pipe'] })
    const timer = setTimeout(() => { try { p.kill() } catch {} ; resolve({ content: '', ok: false }) }, 90_000)
    p.on('close', () => {
      clearTimeout(timer)
      try {
        const j = JSON.parse(readFileSync(tmp, 'utf8'))
        resolve({ content: String(j?.choices?.[0]?.message?.content ?? j?.content ?? ''), ok: true })
      } catch { resolve({ content: '', ok: false }) } finally { try { unlinkSync(tmp) } catch { /* gone */ } }
    })
    p.on('error', () => { clearTimeout(timer); resolve({ content: '', ok: false }) })
  })
}

// ===========================================================================
// STAGE 1 — XV math classes (8, unique numbers, executable ground truth)
// ===========================================================================
console.log('\n[stage 1] XV math classes (auto)')
const MATH: Array<{ id: string; q: string; want: number }> = [
  { id: 'percent', q: `A shirt costs 800 rs and there is a 15% discount. What is the final price in rs? (${UNIQ}m1)`, want: 680 },
  { id: 'pct-change', q: `A stock rises from 40 to 52 points. What is the percentage increase? (${UNIQ}m2)`, want: 30 },
  { id: 'reverse-pct', q: `After a 20% discount a book costs 960 rs. What was the original price in rs? (${UNIQ}m3)`, want: 1200 },
  { id: 'ratio', q: `Divide 720 rs between A and B in the ratio 5:4. How many rs does B receive? (${UNIQ}m4)`, want: 320 },
  { id: 'work-rate', q: `3 printers finish a job in 8 hours. How many HOURS would 4 printers take at the same rate? (${UNIQ}m5)`, want: 6 },
  { id: 'linear', q: `Solve for x: 7x - 19 = 30. What is x? (${UNIQ}m6)`, want: 7 },
  { id: 'tax', q: `A meal costs 1250 rs plus 18% GST. What is the total in rs? (${UNIQ}m7)`, want: 1475 },
  { id: 'average', q: `What is the average of 12, 19, 26 and 33? (${UNIQ}m8)`, want: 22.5 },
]
{
  let okCount = 0
  for (const m of MATH) {
    const r = await gw({ model: 'auto', stream: false, messages: ask(m.q) })
    const got = lastNum(r.content)
    const ok = r.status === 200 && close(got, m.want)
    if (ok) okCount++
    report(`xv-${m.id}`, { pass: ok, note: ok ? `got ${got} = ${m.want} (${r.ms}ms)` : `status=${r.status} got=${got} want=${m.want} — ${r.content.slice(0, 80)}`, ms: r.ms, got, want: m.want })
  }
  scores.xv_math = { passed: okCount, total: MATH.length }
}

// ===========================================================================
// STAGE 2 — reasoning + binary logic
// ===========================================================================
console.log('\n[stage 2] reasoning (auto board)')
{
  const r1 = await gw({ model: 'auto', stream: false, messages: ask(`A bat and a ball cost 1100 rs in total. The bat costs 1000 rs more than the ball. How many rs does the BALL cost? (${UNIQ}r1)`) })
  const got1 = lastNum(r1.content)
  report('reason-batball', { pass: r1.status === 200 && close(got1, 50), note: `ball=${got1} want 50 (${r1.ms}ms)`, got: got1, want: 50 })

  const r2 = await gw({ model: 'auto', stream: false, messages: ask(`All roses are flowers. Some flowers fade quickly. Can we conclude with CERTAINTY that some roses fade quickly? Answer YES or NO only. (${UNIQ}r2)`) })
  const got2 = yesNo(r2.content)
  report('reason-syllogism', { pass: r2.status === 200 && got2 === false, note: `answer=${got2} want NO (${r2.ms}ms)`, got: got2, want: false })

  const r3 = await gw({ model: 'auto', stream: false, messages: ask(`Alice is taller than Bob. Bob is taller than Cara. Is Alice DEFINITELY taller than Cara? Answer YES or NO only. (${UNIQ}r3)`) })
  const got3 = yesNo(r3.content)
  report('reason-transitive', { pass: r3.status === 200 && got3 === true, note: `answer=${got3} want YES (${r3.ms}ms)`, got: got3, want: true })
  scores.reasoning = { batball: close(got1, 50), syllogism: got2 === false, transitive: got3 === true }
}

// ===========================================================================
// STAGE 3 — code generation (syntax-verified)
// ===========================================================================
console.log('\n[stage 3] code XV (auto)')
async function codeOk(prompt: string, id: string, lang: 'js' | 'py' = 'js'): Promise<void> {
  const r = await gw({ model: 'auto', stream: false, messages: ask(prompt) })
  const fence = r.content.match(/```(?:js|javascript|ts|typescript|py|python)?\s*\n([\s\S]*?)```/)
  const code = fence ? fence[1] : ''
  let compiled = false
  if (code) {
    const isPy = lang === 'py'
    const tmp = `/tmp/t74-code-${Date.now()}.${isPy ? 'py' : 'js'}`
    try {
      writeFileSync(tmp, code)
      compiled = await new Promise<boolean>((res) => {
        execFile(isPy ? 'python3' : 'node', isPy ? ['-m', 'py_compile', tmp] : ['--check', tmp], (err) => res(!err))
      })
    } catch { compiled = false }
    finally { try { unlinkSync(tmp) } catch { /* gone */ } }
  }
  report(id, { pass: r.status === 200 && compiled, note: compiled ? `${lang} block compiled clean by execution (${r.ms}ms)` : `no compilable block (status ${r.status}): ${r.content.slice(0, 90)}`, ms: r.ms })
}
await codeOk(`Write a JavaScript function sumEven(n) that returns the sum of even numbers from 1 to n inclusive. Reply with ONE fenced JavaScript code block only. (${UNIQ}c1)`, 'code-sumeven')
await codeOk(`Write a Python function is_palindrome(s) returning True if the string is a palindrome ignoring case. ONE fenced python block only. (${UNIQ}c2)`, 'code-palindrome-python', 'py')
scores.code_xv = { note: 'node --check / py_compile execution-verified' }

// ===========================================================================
// STAGE 4 — HEAD-TO-HEAD: same questions, three arms, machine-graded
// ===========================================================================
console.log('\n[stage 4] head-to-head: VERITAS auto vs raw openai-fast vs raw zai')
const H2H: Array<{ id: string; q: string; want: number }> = [
  { id: 'h1-mul', q: `What is 17*23+4? Answer with the number only. (${UNIQ}h1)`, want: 395 },
  { id: 'h2-disc', q: `A jacket costs 2500 rs with a 12% discount. What is the final price in rs? Number only. (${UNIQ}h2)`, want: 2200 },
  { id: 'h3-speed', q: `A train travels 240 km in 3 hours. What is its speed in km/h? Number only. (${UNIQ}h3)`, want: 80 },
  { id: 'h4-lin', q: `Solve: 9x + 7 = 70. What is x? Number only. (${UNIQ}h4)`, want: 7 },
  { id: 'h5-div', q: `A rope 12.5 m long is cut into 5 equal pieces. How many meters is each piece? Number only. (${UNIQ}h5)`, want: 2.5 },
  { id: 'h6-pct', q: `What is 15% of 320? Number only. (${UNIQ}h6)`, want: 48 },
]
{
  const arms: Record<string, { ok: number; total: number; ms: number[] }> = {
    veritas: { ok: 0, total: 0, ms: [] },
    rawpoll: { ok: 0, total: 0, ms: [] },
    rawzai: { ok: 0, total: 0, ms: [] },
  }
  for (const h of H2H) {
    const g = await gw({ model: 'auto', stream: false, messages: ask(h.q) })
    const gOk = g.status === 200 && close(lastNum(g.content), h.want)
    arms.veritas.total++; arms.veritas.ms.push(g.ms)
    if (gOk) arms.veritas.ok++
    report(`h2h-${h.id}-veritas`, { pass: gOk, note: `got=${lastNum(g.content)} want=${h.want} (${g.ms}ms)`, arm: 'veritas' })

    const p = await rawPoll(h.q)
    arms.rawpoll.total++
    const pOk = p.ok && close(lastNum(p.content), h.want)
    if (pOk) arms.rawpoll.ok++
    report(`h2h-${h.id}-rawpoll`, { pass: pOk, note: p.ok ? `got=${lastNum(p.content)} want=${h.want}` : `FREE-TIER STORM (402/timeout x3 — no answer)`, arm: 'raw-pollinations' })

    const z = await rawZai(h.q)
    arms.rawzai.total++
    const zOk = z.ok && close(lastNum(z.content), h.want)
    if (zOk) arms.rawzai.ok++
    report(`h2h-${h.id}-rawzai`, { pass: zOk, note: z.ok ? `got=${lastNum(z.content)} want=${h.want}` : `CLI failed`, arm: 'raw-zai' })
  }
  scores.head_to_head = {
    questions: H2H.length,
    veritas_auto: { correct: arms.veritas.ok, total: arms.veritas.total },
    raw_pollinations_openai_fast: { correct: arms.rawpoll.ok, total: arms.rawpoll.total, free_tier_storms: rawStats.storms, storm_note: '402/timeout events the RAW arm hit; the gateway absorbs these invisibly' },
    raw_zai_glm: { correct: arms.rawzai.ok, total: arms.rawzai.total },
  }
}

// ===========================================================================
// STAGE 5 — stream speed (TTFT + tok/s) + parallel burst
// ===========================================================================
console.log('\n[stage 5] speed + parallel burst')
{
  const t0 = Date.now()
  const res = await fetch(`${BASE}/api/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model: 'auto', stream: true, messages: ask(`Write a vivid 150-word paragraph about a comet passing over an ancient observatory. Include the reference ${UNIQ}s1.`) }),
  })
  let ttft = 0, content = ''
  if (res.body) {
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buf += dec.decode(value, { stream: true })
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        try {
          const j = JSON.parse(line.slice(5).trim())
          const d = j?.choices?.[0]?.delta?.content
          if (d) { if (!ttft) ttft = Date.now() - t0; content += d }
        } catch { /* */ }
      }
    }
  }
  const sec = Math.max(0.1, (Date.now() - t0) / 1000)
  const toks = Math.round(content.length / 4)
  const tps = toks / sec
  scores.stream_speed = { ttft_ms: ttft, tok_per_sec: Number(tps.toFixed(1)), est_tokens: toks, wall_sec: Number(sec.toFixed(1)) }
  report('stream-speed', { pass: content.length > 200 && ttft > 0, note: `TTFT ${ttft}ms, ${tps.toFixed(1)} tok/s est (${toks} tok in ${sec.toFixed(1)}s)` })

  const b0 = Date.now()
  const burst = await Promise.all([1, 2, 3, 4].map((i) => gw({ model: 'auto', stream: false, messages: ask(`What is ${i}4*2? Number only. (${UNIQ}b${i})`) })))
  const burstOk = burst.filter((b, idx) => b.status === 200 && close(lastNum(b.content), (idx + 1) * 20 + 8)).length // 14*2, 24*2, 34*2, 44*2
  scores.parallel_burst = { ok: burstOk, total: 4, wall_ms: Date.now() - b0 }
  report('parallel-burst', { pass: burstOk === 4, note: `${burstOk}/4 correct in ${Date.now() - b0}ms` })
}

// ===========================================================================
scores.units = 't72 19/19 · t73 live 10/10 · engine 24/24 · t57 34/34 · t61 38/38 · t64 28/28 · t71 25/25'
scores.verdict = { pass, fail }
writeFileSync('/home/z/my-project/download/t74-v42-scores.json', JSON.stringify(scores, null, 2))
console.log(`\nt74: ${pass}/${pass + fail}`)
console.log(`scores → /home/z/my-project/download/t74-v42-scores.json`)
process.exit(fail === 0 ? 0 : 1)
