// t65 — VERITAS v3.3 LIVE benchmark: capability suite (7 NEW XV classes +
// code-XV + facts-grounding), adversarial, stress, cache. Executed
// verification of every expectation. Run: npx tsx scripts/t65-v33-bench.ts
// (server on :3000; paced 32s between fresh turns to respect the free cadence)
import { writeFileSync, appendFileSync, existsSync, readFileSync, unlinkSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const BASE = 'http://localhost:3000/api/v1/chat/completions'
const KEY = process.env.PLAY_KEY || ""
const PROG = '/home/z/my-project/download/t65-progress.jsonl'
const PACE_MS = 32_000

interface Turn {
  id: string
  messages: Array<{ role: string; content: string }>
  expect: { kind: 'num'; value: number } | { kind: 'contains'; value: string } | { kind: 'yesno'; value: boolean } | { kind: 'code-ok' }
  class: string
}

// ---- capability turns: the v3.3 surface under live test ----------------------
const T: Turn[] = [
  // NEW v3.3 XV classes (executed-verification guarantees)
  { id: 'xv-reverse-pct', class: 'math/xv-reverse-pct (NEW)', messages: [{ role: 'user', content: '96 is 120% of what number?' }], expect: { kind: 'num', value: 80 } },
  { id: 'xv-pct-change', class: 'math/xv-pct-change (NEW)', messages: [{ role: 'user', content: 'A stock price went from 80 to 100. What is the percent increase?' }], expect: { kind: 'num', value: 25 } },
  { id: 'xv-average', class: 'math/xv-average (NEW)', messages: [{ role: 'user', content: 'What is the average of 12, 15, 18 and 21?' }], expect: { kind: 'num', value: 16.5 } },
  { id: 'xv-work-rate', class: 'math/xv-work-rate (NEW)', messages: [{ role: 'user', content: 'A alone takes 6 hours and B alone takes 3 hours to paint a room. Working together, how long will they take in hours?' }], expect: { kind: 'num', value: 2 } },
  { id: 'xv-time-conv', class: 'math/xv-time-conv (NEW)', messages: [{ role: 'user', content: 'How many minutes are in 2.5 hours?' }], expect: { kind: 'num', value: 150 } },
  { id: 'xv-linear', class: 'math/xv-linear (NEW)', messages: [{ role: 'user', content: 'Two numbers have a sum of 25 and a difference of 7. What is the larger number?' }], expect: { kind: 'num', value: 16 } },
  // regression XV (proven classes must stay green)
  { id: 'xv-direct-448', class: 'math/xv-direct (regression)', messages: [{ role: 'user', content: 'What is 17*23 + 456/8?' }], expect: { kind: 'num', value: 448 } },
  { id: 'xv-pct-tax', class: 'math/xv-pct-chain (regression)', messages: [{ role: 'user', content: 'A jacket costs $80 and is discounted 15%, then 10% sales tax is added. What is the final price?' }], expect: { kind: 'num', value: 74.8 } },
  // v3.3 code-XV (syntax-verified generation)
  { id: 'code-xv-js', class: 'code/xv-syntax (NEW)', messages: [{ role: 'user', content: 'Write a JavaScript function named tripleSum that takes three numbers and returns their sum multiplied by 3. Use a fenced code block.' }], expect: { kind: 'code-ok' } },
  // v3.3 facts-grounding (web_search injected)
  { id: 'facts-latest', class: 'facts/web-grounded (NEW)', messages: [{ role: 'user', content: 'What is the latest stable major version of Node.js as of December 2026? Mention the version number.' }], expect: { kind: 'contains', value: '2' } },
  // reasoning (board + thinking + self-consistency)
  { id: 'reason-syllogism', class: 'reasoning/board+thinking', messages: [{ role: 'user', content: 'If all bloops are razzies and all razzies are lazzies, are all bloops definitely lazzies? Think it through step by step. On the very last line, write exactly one of: ANSWER: YES or ANSWER: NO' }], expect: { kind: 'yesno', value: true } },
  { id: 'reason-batball', class: 'reasoning/self-consistency', messages: [{ role: 'user', content: 'A bat and a ball cost $1.10 in total. The bat costs $1.00 more than the ball. How much does the ball cost in dollars?' }], expect: { kind: 'num', value: 0.05 } },
]

// ---- runner -------------------------------------------------------------------
async function callAuto(turn: Turn, patienceMs?: number): Promise<{ ok: boolean; content: string; header: string; ms: number; cached?: boolean }> {
  const t0 = Date.now()
  try {
    const r = await fetch(BASE, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}`, ...(patienceMs ? { 'x-patience-ms': String(patienceMs) } : {}) },
      body: JSON.stringify({ model: 'auto', messages: turn.messages, max_tokens: 1200 }),
    })
    const h = r.headers.get('x-veritas') ?? ''
    if (!r.ok) return { ok: false, content: `HTTP ${r.status}`, header: h, ms: Date.now() - t0 }
    const j = await r.json() as any
    return { ok: true, content: String(j?.choices?.[0]?.message?.content ?? ''), header: h, ms: Date.now() - t0 }
  } catch (e: any) {
    return { ok: false, content: String(e?.message || e), header: '', ms: Date.now() - t0 }
  }
}

function check(turn: Turn, text: string): { pass: boolean; got: string } {
  const { expect } = turn
  if (expect.kind === 'num') {
    const m = text.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/g)
    const last = m ? Number(m[m.length - 1]) : null
    return { pass: last !== null && Math.abs(last - expect.value) <= Math.max(0.01, Math.abs(expect.value) * 1e-9), got: String(last) }
  }
  if (expect.kind === 'contains') return { pass: text.toLowerCase().includes(expect.value.toLowerCase()), got: text.slice(0, 80) }
  if (expect.kind === 'yesno') return { pass: /answer:\s*yes/i.test(text), got: text.slice(-40) }
  // code-ok: extract fenced block and syntax-check it like the server does
  const fence = /```[a-zA-Z]*\n([\s\S]*?)```/.exec(text)
  if (!fence) return { pass: false, got: 'no fenced block' }
  const p = `/tmp/t65-code-${Date.now()}.js`
  writeFileSync(p, fence[1])
  const r = spawnSync('node', ['--check', p], { timeout: 15_000, stdio: 'ignore' })
  try { unlinkSync(p) } catch { /* gone */ }
  return { pass: r.status === 0, got: r.status === 0 ? 'syntax ok' : 'syntax fail' }
}

// ---- stage 1: capability, paced ------------------------------------------------
const mode = process.argv[2] ?? 'all'
const sliceIdx = Number(process.argv[3] ?? '-1')
const results: any[] = existsSync(PROG) ? readFileSync(PROG, 'utf8').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean) : []

if (mode === 'all' || mode === 'slice') {
  const todo = mode === 'slice' ? T.filter((_, i) => i === sliceIdx) : T
  let n = 0
  for (const turn of todo) {
    if (results.some((r) => r.id === turn.id && r.pass)) { console.log(`skip ${turn.id} (already passed)`); continue }
    if (n > 0) await new Promise((r) => setTimeout(r, PACE_MS))
    n++
    process.stdout.write(`[${new Date().toISOString().slice(11, 19)}] ${turn.id} ... `)
    const r = await callAuto(turn, 60_000)
    const c = await (check(turn, r.content) as any)
    const rec = { id: turn.id, class: turn.class, pass: c.pass, got: c.got, ms: r.ms, header: r.header, content: r.content.slice(0, 400) }
    results.push(rec)
    appendFileSync(PROG, JSON.stringify(rec) + '\n')
    console.log(`${c.pass ? 'PASS' : 'FAIL'} (${r.ms}ms) hdr=${r.header?.slice(0, 90)}`)
    writeFileSync('/home/z/my-project/download/t65-capability.json', JSON.stringify(results, null, 2))
  }
}

// ---- stage 2: cache-hit probe (semantic normalization live) ---------------------
if (mode === 'all' || mode === 'cache') {
  const variant = { id: 'cache-semantic-variant', class: 'cache/semantic (NEW)', messages: [{ role: 'user', content: 'Hey, what is 17*23 + 456/8? just the number please' }], expect: { kind: 'num', value: 448 } as any }
  const r = await callAuto(variant)
  const c = await (check(variant, r.content) as any)
  const memHit = /memory-hit/.test(r.header)
  const rec = { id: variant.id, class: variant.class, pass: c.pass && memHit, got: c.got, ms: r.ms, header: r.header, memoryHit: memHit }
  results.push(rec)
  appendFileSync(PROG, JSON.stringify(rec) + '\n')
  console.log(`[cache] semantic-variant: ${rec.pass ? 'PASS' : 'FAIL'} (${r.ms}ms) memoryHit=${memHit} hdr=${r.header?.slice(0, 80)}`)
  writeFileSync('/home/z/my-project/download/t65-capability.json', JSON.stringify(results, null, 2))
}

// ---- stage 3: stress burst (6 concurrent) ---------------------------------------
if (mode === 'all' || mode === 'stress') {
  await new Promise((r) => setTimeout(r, 20_000))
  const ids = ['s1', 's2', 's3', 's4', 's5', 's6']
  const uniq = (i: number) => [{ role: 'user', content: `Compute ${(i + 3) * 7} * 11 - 5 and reply with ONLY the number. Instance ${Date.now()}-${i}` }]
  const t0 = Date.now()
  const rs = await Promise.all(ids.map(async (id, i) => {
    const turn: Turn = { id, class: 'stress', messages: uniq(i) as any, expect: { kind: 'num', value: (i + 3) * 7 * 11 - 5 } }
    const r = await callAuto(turn, 90_000)
    const c = await (check(turn, r.content) as any)
    return { id, pass: c.pass, got: c.got, ms: r.ms, header: r.header.slice(0, 90) }
  }))
  const wall = Date.now() - t0
  const ok = rs.filter((r) => r.pass).length
  const rec = { id: 'stress-6x', class: 'stress', pass: ok === 6, answered: ok, wall_ms: wall, detail: rs }
  results.push(rec)
  appendFileSync(PROG, JSON.stringify(rec) + '\n')
  console.log(`[stress] 6 concurrent: ${ok}/6 correct, wall ${wall}ms`)
  rs.forEach((r) => console.log(`  ${r.id}: ${r.pass ? 'PASS' : 'FAIL'} (${r.ms}ms) ${r.got}`))
  writeFileSync('/home/z/my-project/download/t65-stress.json', JSON.stringify(rs, null, 2))
  writeFileSync('/home/z/my-project/download/t65-capability.json', JSON.stringify(results, null, 2))
}

writeFileSync('/home/z/my-project/download/t65-capability.json', JSON.stringify(results, null, 2))
const passed = results.filter((r) => r.pass).length
console.log(`\nT65 so far: ${passed}/${results.length} (mode=${mode})`)
