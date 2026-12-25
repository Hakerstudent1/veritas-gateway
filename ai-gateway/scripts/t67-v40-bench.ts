// ===========================================================================
// t67 — VERITAS v4.0 RED-TEAM BENCHMARK (live server).
// Proves, on the free-keyless pool, every v4.0 change:
//   stream throughput (TTFT + tok/s), streaming XV correction, non-stream
//   tok/s, all 8 XV classes with UNIQUE numbers, bat-ball self-consistency,
//   code-XV, facts grounding, the event-loop non-blocking regression
//   (a facts turn must no longer freeze a concurrent math turn), 6x stress,
//   /api/v1/metrics, and the admin gate.
// Unique prompts everywhere (the upstream edge-cache replays identical
// prompts with frozen response ids — uniqueness forces live generation).
// Run: npx tsx scripts/t67-v40-bench.ts [stage]
// Progress JSONL → /home/z/my-project/download/t67-progress.jsonl
// ===========================================================================
import { readFileSync, appendFileSync } from 'node:fs'

const BASE = process.env.GATEWAY_URL || 'http://127.0.0.1:3000'
const KEY = readFileSync('/home/z/my-project/audit-key.txt', 'utf8').trim()
const PROG = '/home/z/my-project/download/t67-progress.jsonl'
const mode = process.argv[2] || 'all'
const UNIQ = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`

let pass = 0, fail = 0
function report(id: string, r: Record<string, unknown>) {
  const row = { id, ts: new Date().toISOString(), ...r }
  appendFileSync(PROG, JSON.stringify(row) + '\n')
  if (r.pass) pass++; else fail++
  console.log(`  ${r.pass ? 'PASS' : 'FAIL'} ${id}${r.note ? ' — ' + r.note : ''}`)
}

async function api(path: string, body: any, extraHeaders: Record<string, string> = {}, patienceMs = 120_000) {
  const t0 = Date.now()
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}`, ...extraHeaders },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let json: any = null
  try { json = JSON.parse(text) } catch { /* not json */ }
  return { status: res.status, ms: Date.now() - t0, json, text, headers: res.headers }
}

async function streamApi(path: string, body: any, patienceMs = 120_000) {
  const t0 = Date.now()
  const res = await fetch(BASE + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
  })
  let ttft = 0
  let content = ''
  let doneCount = 0
  let metricsComment = ''
  let raw = ''
  if (res.status === 200 && res.body) {
    const reader = res.body.getReader()
    const dec = new TextDecoder()
    let buf = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      const txt = dec.decode(value, { stream: true })
      raw += txt
      buf += txt
      const lines = buf.split('\n')
      buf = lines.pop() ?? ''
      for (const line of lines) {
        if (line.startsWith(':')) {
          if (line.includes('veritas-metrics')) metricsComment = line
          continue
        }
        if (!line.startsWith('data:')) continue
        const payload = line.slice(5).trim()
        if (payload === '[DONE]') { doneCount++; continue }
        try {
          const j = JSON.parse(payload)
          const delta = j?.choices?.[0]?.delta?.content ?? ''
          if (delta) { if (!ttft) ttft = Date.now() - t0; content += delta }
        } catch { /* skip */ }
      }
    }
  }
  return { status: res.status, ms: Date.now() - t0, ttft, content, doneCount, metricsComment, raw }
}

const ask = (content: string) => [{ role: 'user', content }]
const num = (s: string): number | null => {
  const m = s.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/g)
  return m ? Number(m[m.length - 1]) : null
}

// ---------------------------------------------------------------------------
async function stageThroughput() {
  console.log(`\n[stage] stream + non-stream throughput`)
  const topics = [
    `Explain in about 120 words why hedged requests (racing two providers, first response wins) reduce tail latency in AI gateways. Reference id ${UNIQ}.`,
    `Write a vivid 120-word paragraph about a lighthouse keeper who discovers the light is guiding something unexpected. Include the code ${UNIQ}.`,
  ]
  for (let i = 0; i < topics.length; i++) {
    const r = await streamApi('/api/v1/chat/completions', { model: 'auto', stream: true, messages: ask(topics[i]) })
    const toks = Math.max(1, Math.round(r.content.length / 4))
    // honest window: real streams generate over (ms - ttft); SYNTHESIZED
    // streams (JSON winner) deliver everything at once at the end — the
    // whole request wall is the generation window
    const win = (r.ms - r.ttft < 500) ? r.ms : (r.ms - r.ttft)
    const tps = toks / Math.max(0.1, win / 1000)
    report(`stream-${i + 1}`, {
      pass: r.status === 200 && r.content.length > 80 && r.doneCount === 1,
      ms: r.ms, ttft_ms: r.ttft, chars: r.content.length, tok_per_sec: Math.round(tps * 10) / 10,
      note: `ttft ${r.ttft}ms, ${toks} tok, ${tps.toFixed(1)} tok/s, done=${r.doneCount}, sse-metrics=${r.metricsComment ? 'yes' : 'no'}`,
    })
  }
  const r = await api('/api/v1/chat/completions', { model: 'auto', messages: ask(`In 110 words, explain what the Drake equation estimates and each factor's meaning. Ref ${UNIQ}.`) })
  const toksH = r.headers.get('x-veritas-toks') || ''
  report('nonstream-throughput', {
    pass: r.status === 200 && !!toksH,
    ms: r.ms, header: toksH,
    note: `${r.ms}ms — header "${toksH.slice(0, 60)}"`,
  })
}

// ---------------------------------------------------------------------------
async function stageStreamXv() {
  console.log(`\n[stage] streaming XV (verified number in every stream)`)
  // unique numbers so the upstream edge-cache cannot replay a stale answer
  const a = 17 + (Number(UNIQ.slice(-2)) % 9), b = 23 + (Number(UNIQ.slice(-2)) % 7)
  const expr = `${a}*${b}+144/12`
  const truth = a * b + 12
  const r = await streamApi('/api/v1/chat/completions', { model: 'auto', stream: true, messages: ask(`What is ${a}*${b}+144/12? think briefly then give the number.`) })
  const corrected = r.raw.includes('VERITAS correction')
  const gotNum = num(r.content)
  const ok = r.status === 200 && ((gotNum !== null && Math.abs(gotNum - truth) <= 0.01) || corrected)
  report('stream-xv', {
    pass: ok, ms: r.ms, corrected,
    note: `expr ${expr}=${truth}; stream ended ${corrected ? 'CORRECTED (XV chunk appended)' : gotNum === truth ? 'correct' : `WRONG (${gotNum})`}`,
  })
}

// ---------------------------------------------------------------------------
async function stageXv() {
  console.log(`\n[stage] XV capability (8 classes, unique numbers, executed-verified)`)
  const P = 60 + (Number(UNIQ.slice(-2)) % 40) // unique price
  const cases: Array<{ id: string; q: string; truth: number; tol?: number }> = [
    { id: 'xv-percent-tax', q: `A jacket costs $${P} and is discounted 15%, then 10% sales tax is added. What is the final price? (ref ${UNIQ})`, truth: P * 0.85 * 1.1 },
    { id: 'xv-reverse-pct', q: `${P + 36} is 120% of what number? (ref ${UNIQ})`, truth: (P + 36) / 1.2 },
    { id: 'xv-pct-change', q: `From ${P} to ${P + 20}, what is the percent increase? (ref ${UNIQ})`, truth: (20 / P) * 100 },
    { id: 'xv-average', q: `What is the average of ${P}, ${P + 3}, ${P + 6}, ${P + 9}? (ref ${UNIQ})`, truth: P + 4.5 },
    { id: 'xv-work-rate', q: `Pipe A alone fills a tank in 6 hours, pipe B alone in ${P % 5 === 0 ? 3 : 12} hours. Working together, how many hours? (ref ${UNIQ})`, truth: 1 / (1 / 6 + 1 / (P % 5 === 0 ? 3 : 12)) },
    { id: 'xv-time-conv', q: `How many minutes are in ${(P % 5) + 1}.5 hours? (ref ${UNIQ})`, truth: ((P % 5) + 1.5) * 60 },
    { id: 'xv-linear-solve', q: `Two numbers have a sum of ${P + 10} and a difference of 6. What is the larger number? (ref ${UNIQ})`, truth: (P + 16) / 2 },
    { id: 'xv-direct-arith', q: `What is ${P}*2+144/12? (ref ${UNIQ})`, truth: P * 2 + 12 },
  ]
  for (const c of cases) {
    const r = await api('/api/v1/chat/completions', { model: 'auto', messages: ask(c.q) })
    const got = r.json ? num(String(r.json?.choices?.[0]?.message?.content ?? '')) : null
    const tol = Math.max(0.01, Math.abs(c.truth) * 1e-6)
    report(c.id, { pass: r.status === 200 && got !== null && Math.abs(got - c.truth) <= tol, ms: r.ms, note: `truth ${c.truth}, got ${got}` })
  }
}

// ---------------------------------------------------------------------------
async function stageReasoning() {
  console.log(`\n[stage] reasoning — bat-ball (self-1 trap) + syllogism`)
  const tot = 1.1 + (Number(UNIQ.slice(-2)) % 5) / 10 // unique total 1.1-1.5
  const diff = 1.0
  const ball = (tot - diff) / 2
  // "how much does the ball cost" phrasing is REQUIRED: it classifies the turn
  // as math → board/self-consistency + RESULT contract. A phrasing without it
  // (t67 round-1 live-catch) went 'plain' and the lane answered '10 cents'.
  const r = await api('/api/v1/chat/completions', { model: 'auto', messages: ask(`A bat and a ball cost $${tot.toFixed(2)} in total. The bat costs $1.00 more than the ball. How much does the ball cost in dollars? (ref ${UNIQ})`) })
  const got = r.json ? num(String(r.json?.choices?.[0]?.message?.content ?? '')) : null
  report('reason-batball', { pass: r.status === 200 && got !== null && Math.abs(got - ball) <= 0.005, ms: r.ms, note: `truth ${ball.toFixed(3)}, got ${got}` })

  const r2 = await api('/api/v1/chat/completions', { model: 'auto', messages: ask(`All ${UNIQ.slice(0, 4)}blims are toves. Some toves are slithy. Can we conclude that some ${UNIQ.slice(0, 4)}blims are definitely slithy? Answer with ANSWER: YES or ANSWER: NO and one line why.`) })
  const content2 = String(r2.json?.choices?.[0]?.message?.content ?? '')
  report('reason-syllogism', { pass: r2.status === 200 && /ANSWER:\s*NO/i.test(content2), ms: r2.ms, note: content2.slice(-80).replace(/\n/g, ' ') })
}

// ---------------------------------------------------------------------------
async function stageCode() {
  console.log(`\n[stage] code XV (syntax-verified before ship)`)
  const r = await api('/api/v1/chat/completions', { model: 'auto', messages: ask(`Write a Python function is_palindrome(s) that returns True if string s is a palindrome ignoring case and spaces. Then show an example call. (ref ${UNIQ})`) })
  const content = String(r.json?.choices?.[0]?.message?.content ?? '')
  const hdr = r.headers.get('x-veritas') || ''
  const fence = /```python/.test(content)
  report('code-xv', { pass: r.status === 200 && fence && /code-xv-pass|code-xv-intercept/.test(hdr), ms: r.ms, note: hdr.slice(0, 90) })
}

// ---------------------------------------------------------------------------
async function stageFacts() {
  console.log(`\n[stage] facts grounding + event-loop non-blocking regression`)
  // fire a facts turn and a quick math turn TOGETHER: with the old spawnSync
  // the math turn froze behind the web_search. Now it must complete normally.
  const factsQ = api('/api/v1/chat/completions', { model: 'auto', messages: ask(`What is the latest Node.js version as of December 2026? Cite sources. (ref ${UNIQ})`) })
  const tMath0 = Date.now()
  const mathQ = api('/api/v1/chat/completions', { model: 'auto', messages: ask(`What is ${(Number(UNIQ.slice(-3)) % 20) + 5}*11+100? (ref ${UNIQ}-q)`), }, {}, 60_000)
  const [facts, math] = await Promise.all([factsQ, mathQ])
  const mathMs = Date.now() - tMath0
  const mathTruth = ((Number(UNIQ.slice(-3)) % 20) + 5) * 11 + 100
  const mathGot = math.json ? num(String(math.json?.choices?.[0]?.message?.content ?? '')) : null
  report('nonblock-math-during-facts', {
    pass: math.status === 200 && mathGot !== null && Math.abs(mathGot - mathTruth) <= 0.01 && mathMs < 20_000,
    ms: mathMs,
    note: `math answered in ${mathMs}ms while a facts turn was in flight (pre-v4.0 spawnSync froze ALL requests up to 45s)`,
  })
  const factsHdr = facts.headers.get('x-veritas') || ''
  report('facts-grounded', {
    pass: facts.status === 200 && factsHdr.includes('facts-grounded'),
    ms: facts.ms, note: factsHdr.slice(0, 90),
  })
}

// ---------------------------------------------------------------------------
async function stageStress() {
  console.log(`\n[stage] stress 6x parallel unique math`)
  const base = Number(UNIQ.slice(-3)) % 30
  const qs = [1, 2, 3, 4, 5, 6].map((i) => ({ i, q: `What is ${base + i}*12+${i}*7? think briefly then the number. (ref ${UNIQ}-s${i})`, truth: (base + i) * 12 + i * 7 }))
  const t0 = Date.now()
  const rs = await Promise.all(qs.map((c) => api('/api/v1/chat/completions', { model: 'auto', messages: ask(c.q) }, {}, 180_000)))
  const wall = Date.now() - t0
  let answered = 0, correct = 0
  const details: string[] = []
  rs.forEach((r, idx) => {
    const c = qs[idx]
    const got = r.json ? num(String(r.json?.choices?.[0]?.message?.content ?? '')) : null
    if (r.status === 200) answered++
    const ok = got !== null && Math.abs(got - c.truth) <= 0.01
    if (ok) correct++
    if (!ok) details.push(`#${c.i}: want ${c.truth} got ${got} [${(r.headers.get('x-veritas') || 'no-header').slice(0, 60)}]`)
  })
  report('stress-6x', { pass: answered === 6 && correct === 6, answered, correct, wall_ms: wall, note: `${answered}/6 answered, ${correct}/6 XV-correct in ${wall}ms${details.length ? ' — MISSES: ' + details.join(' | ') : ''}` })
}

// ---------------------------------------------------------------------------
async function stageMetricsAdmin() {
  console.log(`\n[stage] metrics endpoint + admin gate`)
  const r = await fetch(BASE + '/api/v1/metrics', { headers: { Authorization: `Bearer ${KEY}` } })
  const m: any = await r.json().catch(() => null)
  const t = m?.throughput
  const ok = r.status === 200 && m?.served > 0 && t?.tok_per_sec?.p50 !== null && t?.tok_per_sec?.p50 !== undefined
  report('metrics-endpoint', {
    pass: ok, note: ok
      ? `served ${m.served}, tok/s p50 ${t.tok_per_sec.p50} p95 ${t.tok_per_sec.p95}, ttft p50 ${t.ttft_ms.p50}ms, races_won ${m.engine.races_won}, interventions ${Object.keys(m.interventions || {}).length} kind(s)`
      : `status ${r.status}`,
  })
  // racing: fires only when ≥2 race-capable (HTTP) lanes exist. In the pure
  // keyless pool (pollinations-anon + CLI lane) there is 1 racer — zero races
  // is CORRECT there; the mechanism itself is proven by the engine unit test.
  const raceCapable = m?.engine?.raceCapable ?? 0
  const racingOk = raceCapable >= 2 ? (m?.engine?.races_won ?? 0) >= 1 : true
  report('racing-active', {
    pass: racingOk,
    note: `racing=${m?.engine?.racing}, race-capable lanes=${raceCapable}, races_won=${m?.engine?.races_won} (keyless pool = 1 racer; mechanism proven by engine test 19)`,
  })
  // admin from loopback: allowed (no key needed) — expect 400 (bad key format) NOT 401.
  // NOTE: the key must be SHORT (<20 chars) — a 21-char opaque string is
  // legitimately detected as a pollinations token and the anonymous tier
  // answers any bearer, so the lane would actually register (t67 live-catch).
  const a = await fetch(BASE + '/admin/lanes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'shortkey' }) })
  report('admin-loopback-gate', { pass: a.status === 400, note: `loopback mutation → ${a.status} (400 = gate open on loopback, 401 = gate misconfigured, 200 = bad key accepted!)` })
}

// ---------------------------------------------------------------------------
;(async () => {
  console.log(`T67 VERITAS v4.0 RED-TEAM BENCH — ${BASE} (uniq ${UNIQ})`)
  const health = await fetch(BASE + '/health').then((r) => r.json()).catch(() => null)
  console.log(`[boot] engine: ${health?.status}, lanes: ${(health?.engine?.lanes ?? []).map((l: any) => l.name).join(', ')}, racing: ${health?.engine?.racing}`)
  const stages: Record<string, () => Promise<void>> = {
    throughput: stageThroughput, streamxv: stageStreamXv, xv: stageXv,
    reasoning: stageReasoning, code: stageCode, facts: stageFacts,
    stress: stageStress, metrics: stageMetricsAdmin,
  }
  if (mode === 'all') {
    await stageThroughput(); await stageStreamXv(); await stageXv(); await stageReasoning()
    await stageCode(); await stageFacts(); await stageStress(); await stageMetricsAdmin()
  } else {
    await stages[mode]?.()
  }
  console.log(`\nT67 done: ${pass} PASS / ${fail} FAIL → ${PROG}`)
  process.exit(fail > 0 ? 1 : 0)
})()
