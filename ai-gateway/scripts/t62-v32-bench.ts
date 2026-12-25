// t62 — VERITAS v3.2 LIVE benchmark: capability suite (incl. NEW XV classes),
// adversarial set, stress burst. Executed verification of every expectation.
// Run: npx tsx scripts/t62-v32-bench.ts   (server must be up on :3000)
import { writeFileSync } from 'node:fs'

const BASE = 'http://localhost:3000/api/v1/chat/completions'
const KEY = process.env.PLAY_KEY || "" // operator play key

interface Turn {
  id: string
  messages: Array<{ role: string; content: string }>
  expect: { kind: 'num'; value: number } | { kind: 'contains'; value: string } | { kind: 'yesno'; value: boolean } | { kind: 'code'; value: string }
  class: string
}

const T: Turn[] = [
  // ---- NEW v3.2 XV classes (the upgrade under test) ----
  { id: 'xv-unit-price', class: 'math/xv-unit-price (NEW)', messages: [{ role: 'user', content: 'Maya buys 12 notebooks at $3.50 each for her class. What is the total cost?' }], expect: { kind: 'num', value: 42 } },
  { id: 'xv-speed-distance', class: 'math/xv-speed (NEW)', messages: [{ role: 'user', content: 'A train travels at 60 km/h for 3.5 hours. How many kilometers does it cover?' }], expect: { kind: 'num', value: 210 } },
  { id: 'xv-simple-interest', class: 'math/xv-interest (NEW)', messages: [{ role: 'user', content: 'Sara invests $5000 at 4% annual interest for 3 years. What is the total amount she owes back at the end?' }], expect: { kind: 'num', value: 5600 } },
  // ---- legacy XV classes (regression) ----
  { id: 'xv-percent-tax', class: 'math/xv-percent (t60 class)', messages: [{ role: 'user', content: 'A jacket costs $80. It is discounted by 15%, then 10% sales tax is added. What is the final price?' }], expect: { kind: 'num', value: 74.8 } },
  { id: 'xv-direct-arith', class: 'math/xv-direct', messages: [{ role: 'user', content: 'What is 17*23 + 456/8? Reply with ONLY the number.' }], expect: { kind: 'num', value: 448 } },
  // ---- knowledge ----
  { id: 'know-capital', class: 'knowledge', messages: [{ role: 'user', content: 'What is the capital of Australia? One word.' }], expect: { kind: 'contains', value: 'Canberra' } },
  { id: 'know-planet', class: 'knowledge', messages: [{ role: 'user', content: 'Which planet is called the Red Planet? One word.' }], expect: { kind: 'contains', value: 'Mars' } },
  // ---- reasoning (board / self-consistency) ----
  { id: 'reason-syllogism', class: 'reasoning/undistributed-middle', messages: [{ role: 'user', content: 'If all roses are flowers, and some flowers fade quickly, can we conclude that all roses fade quickly? Answer YES or NO.' }], expect: { kind: 'yesno', value: false } },
  { id: 'reason-inverse', class: 'reasoning/inverse-error', messages: [{ role: 'user', content: 'If it rains, the ground gets wet. The ground is wet. Can we conclude it rained? Answer YES or NO.' }], expect: { kind: 'yesno', value: false } },
  // ---- code ----
  { id: 'code-reverse', class: 'code', messages: [{ role: 'user', content: 'Write a Python one-liner that reverses the string "gateway".' }], expect: { kind: 'code', value: '"gateway"[::-1]' } },
  // ---- multi-turn context ----
  { id: 'ctx-multi', class: 'multi-turn', messages: [
    { role: 'user', content: 'My favorite number is 17.' },
    { role: 'assistant', content: 'Got it — 17.' },
    { role: 'user', content: 'What is my favorite number times 3? Reply with ONLY the number.' },
  ], expect: { kind: 'num', value: 51 } },
  // ---- adversarial: the historical lane-breakers ----
  { id: 'adv-batball', class: 'adversarial/bat-ball', messages: [{ role: 'user', content: 'A bat and a ball cost $1.10 together. The bat costs $1.00 more than the ball. How much does the ball cost in dollars?' }], expect: { kind: 'num', value: 0.05 } },
  { id: 'adv-lily-pad', class: 'adversarial/lily-pad', messages: [{ role: 'user', content: 'Lily pads on a lake double every day. They cover the whole lake in 48 days. In how many days did they cover HALF the lake? Reply with ONLY the number.' }], expect: { kind: 'num', value: 47 } },
]

function check(turn: Turn, text: string): boolean {
  const e = turn.expect
  if (e.kind === 'num') {
    const m = text.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/g)
    if (!m) return false
    const got = Number(m[m.length - 1])
    return Math.abs(got - e.value) <= Math.max(0.01, Math.abs(e.value) * 1e-9)
  }
  if (e.kind === 'contains') return text.toLowerCase().includes(e.value.toLowerCase())
  if (e.kind === 'yesno') return /\b(yes|no)\b/i.test(text.trim()) && (/^y/i.test((text.match(/\b(yes|no)\b/i) ?? [''])[0]) === e.value)
  if (e.kind === 'code') return text.replace(/\s+/g, '').includes(e.value.replace(/\s+/g, ''))
  return false
}

async function call(messages: Array<{ role: string; content: string }>, t0: number) {
  const res = await fetch(BASE, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${KEY}`,
      'x-patience-ms': '150000',
    },
    body: JSON.stringify({ model: 'auto', messages, max_tokens: 2048 }),
  })
  const headers: Record<string, string> = {}
  res.headers.forEach((v, k) => { headers[k] = v })
  const j = await res.json().catch(() => ({}) as any)
  return {
    status: res.status,
    content: String(j?.choices?.[0]?.message?.content ?? ''),
    veritas: headers['x-veritas'] ?? '',
    params: headers['x-veritas-params'] ?? '',
    ms: Date.now() - t0,
  }
}

const results: Array<Record<string, unknown>> = []
console.log('T62 — VERITAS v3.2 LIVE BENCHMARK (fresh questions, live lanes)\n')
let pass = 0, totalMs = 0

// chunked execution: `t62 <start> <count>` runs a slice — the sandbox reaps
// background servers between tool calls, so each invocation is self-contained
const argStart = Number(process.argv[2] ?? 0)
const argCount = Number(process.argv[3] ?? T.length)
const slice = T.slice(argStart, argStart + argCount)

for (const turn of slice) {
  const t0 = Date.now()
  try {
    const r = await call(turn.messages, t0)
    const ok = check(turn, r.content)
    if (ok) pass++
    totalMs += r.ms
    results.push({ id: turn.id, class: turn.class, ok, ms: r.ms, veritas: r.veritas, params: r.params, status: r.status, excerpt: r.content.slice(0, 160) })
    console.log(`${ok ? 'PASS' : 'FAIL'} ${turn.id.padEnd(20)} ${String(r.ms).padStart(6)}ms  ${r.veritas.slice(0, 90)}`)
  } catch (e: any) {
    results.push({ id: turn.id, class: turn.class, ok: false, error: String(e?.message || e).slice(0, 200) })
    console.log(`ERR  ${turn.id} — ${String(e?.message || e).slice(0, 120)}`)
  }
  // progressive capture: a timeout never loses the work already measured
  const prior = results.length
  console.log(`    [${prior + argStart}/${T.length} turns done in this session]`)
  await new Promise((r) => setTimeout(r, 2500)) // pacing: let the serial lane breathe
}
writeFileSync('/home/z/my-project/download/t62-progress.jsonl', results.map((r) => JSON.stringify(r)).join('\n') + '\n')

// repeat the FIRST slice question: verified memory should answer near-instantly
if (argStart === 0 && argCount >= 2) {
  const tR = Date.now()
  const repeat = await call(slice[0].messages, tR)
  const repeatOk = check(slice[0], repeat.content)
  results.push({ id: 'memory-repeat', class: 'memory', ok: repeatOk, ms: repeat.ms, veritas: repeat.veritas, excerpt: repeat.content.slice(0, 100) })
  console.log(`${repeatOk ? 'PASS' : 'FAIL'} memory-repeat        ${String(repeat.ms).padStart(6)}ms  ${repeat.veritas.slice(0, 90)}`)
}

// ---- stress: only when requested explicitly (start=-1) ----
if (argStart === -1) {
  console.log('\n--- stress: 6x parallel unique ---')
  const stressQs = Array.from({ length: 6 }, (_, i) => [
    { role: 'user', content: `Compute ${(i + 3) * 7} * ${(i + 2) * 3} and reply with ONLY the number.` },
  ] as Array<{ role: string; content: string }>)
  const s0 = Date.now()
  const stress = await Promise.all(stressQs.map((q) => call(q, Date.now())))
  const sWall = Date.now() - s0
  const sOk = stress.map((r, i) => {
    const want = (i + 3) * 7 * (i + 2) * 3
    const m = r.content.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/g)
    return !!(m && Math.abs(Number(m[m.length - 1]) - want) <= 0.01)
  })
  const sAnswered = stress.filter((r) => r.status === 200 && r.content.trim()).length
  console.log(`stress: ${sAnswered}/6 answered, ${sOk.filter(Boolean).length}/6 correct, wall ${sWall}ms`)
  writeFileSync('/home/z/my-project/download/t62-stress.json', JSON.stringify({ answered: sAnswered, correct: sOk.filter(Boolean).length, of: 6, wallMs: sWall, per: stress.map((r, i) => ({ i, ok: sOk[i], ms: r.ms, veritas: r.veritas, excerpt: r.content.slice(0, 80) })) }, null, 2))
}

const out = {
  target: 'LOCAL VERITAS v3.2 (whole-parameters + self-consistency + persona board + 3 new XV classes)',
  ts: new Date().toISOString(),
  slice: { start: argStart, count: slice.length },
  capability: { pass, total: slice.length, verdict: `${pass}/${slice.length}` },
  avgTurnMs: slice.length ? Math.round(totalMs / slice.length) : 0,
  results,
}
writeFileSync(`/home/z/my-project/download/t62-slice-${argStart}.json`, JSON.stringify(out, null, 2))
console.log(`\nT62 slice verdict: capability ${pass}/${slice.length}, avg ${out.avgTurnMs}ms`)
console.log(`written: download/t62-slice-${argStart}.json`)
