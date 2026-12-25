// ===========================================================================
// test-never429.ts — hostile-upstream proof: the engine must NEVER resolve to
// a 429 and must eventually deliver success while absorbing failures.
//
// Lanes used here are fake upstreams with scripted behavior:
//   - "flaky"       : 429, 429, 500, then 200 ✓  (retry same lane wins)
//   - "retryafter"  : 429 with Retry-After: 1, then 200 ✓ (header respected)
//   - "dead"        : always 503                (failover skips it)
//   - "harderror"   : 400                        (failover, not retry)
// ===========================================================================
import { Never429, type UpstreamCall } from '../src/never429.js'

let pass = 0
let fail = 0
function check(name: string, ok: boolean, note = '') {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (note ? '  -- ' + note : ''))
  ok ? pass++ : fail++
}

function makeLane(script: Array<{ status: number; retryAfter?: number }>): { call: UpstreamCall; hits: () => number } {
  let hits = 0
  const call: UpstreamCall = async () => {
    const step = script[Math.min(hits, script.length - 1)]
    hits++
    const raw = step.retryAfter ? `content-type: application/json\r\nretry-after: ${step.retryAfter}` : 'content-type: application/json'
    return {
      status: step.status,
      raw,
      json: async () => ({ ok: step.status === 200, step: hits }),
    }
  }
  return { call, hits: () => hits }
}

// ---------------------------------------------------------------------------
console.log('--- test 1: flaky lane (429,429,500 → 200) never surfaces 429 ---')
{
  const { call, hits } = makeLane([
    { status: 429 }, { status: 429 }, { status: 500 }, { status: 200 },
  ])
  const e = new Never429({ retryBudgetMs: 15_000 })
  e.register({ name: 'flaky', call, cooldownMs: 10 })
  const r = await e.execute({ model: 'x' })
  check('resolves ok, not 429', r.kind === 'ok', r.kind === 'ok' ? `upstream hits=${hits()}` : JSON.stringify(r))
  check('absorbed 3 failures to reach success', hits() === 4, `hits=${hits()}`)
}

console.log('--- test 2: Retry-After: 1 is respected (cooldown ≥ header) ---')
{
  const { call } = makeLane([{ status: 429, retryAfter: 1 }, { status: 200 }])
  const e = new Never429({ retryBudgetMs: 10_000 })
  e.register({ name: 'ra', call, cooldownMs: 10 })
  const t0 = Date.now()
  const r = await e.execute({ model: 'x' })
  const took = Date.now() - t0
  check('resolves ok', r.kind === 'ok')
  check('waited ~1s per Retry-After', took >= 1000, `took=${took}ms`)
}

console.log('--- test 3: failover — dead lane (503) skipped, healthy lane serves ---')
{
  const dead = makeLane([{ status: 503 }, { status: 503 }, { status: 503 }, { status: 503 }])
  const good = makeLane([{ status: 200 }])
  const e = new Never429({ retryBudgetMs: 20_000 })
  e.register({ name: 'dead', call: dead.call, cooldownMs: 5, maxAttempts: 2 })
  e.register({ name: 'good', call: good.call, cooldownMs: 5 })
  const r = await e.execute({ model: 'x' })
  check('resolves ok via failover', r.kind === 'ok', r.kind === 'ok' ? 'served by good lane' : JSON.stringify(r))
  check('dead lane attempted then abandoned', dead.hits() >= 1 && dead.hits() <= 2, `dead hits=${dead.hits()}`)
}

console.log('--- test 4: hard 400 → failover, never retried to death ---')
{
  const hard = makeLane([{ status: 400 }])
  const good = makeLane([{ status: 200 }])
  const e = new Never429({ retryBudgetMs: 10_000 })
  e.register({ name: 'hard', call: hard.call, cooldownMs: 5 })
  e.register({ name: 'good', call: good.call, cooldownMs: 5 })
  const r = await e.execute({ model: 'x' })
  check('fails over past 400 to success', r.kind === 'ok' && hard.hits() === 1, `hard hits=${hard.hits()}`)
}

console.log('--- test 5: total outage → overloaded (503 shape), NEVER 429 ---')
{
  const dead = makeLane([{ status: 429 }])
  const e = new Never429({ retryBudgetMs: 1_500 })
  e.register({ name: 'all429', call: dead.call, cooldownMs: 200 })
  const r = await e.execute({ model: 'x' })
  check('gives up as overloaded, not 429', r.kind === 'overloaded', r.kind === 'overloaded' ? `retryAfter=${r.retryAfterSec}s` : JSON.stringify(r))
}

console.log('--- test 6: burst of 30 concurrent → all resolve ok, zero 429 ---')
{
  // upstream allows only 2 concurrent; rest would be 429 at other gateways.
  let inFlight = 0
  let rejected = 0
  const call: UpstreamCall = async () => {
    inFlight++
    if (inFlight > 2) { rejected++; inFlight--; return { status: 429, raw: '', json: async () => ({}) } }
    await new Promise((r) => setTimeout(r, 40))
    inFlight--
    return { status: 200, raw: '', json: async () => ({ ok: true }) }
  }
  const e = new Never429({ maxConcurrent: 2, retryBudgetMs: 30_000 })
  e.register({ name: 'burst', call, cooldownMs: 50 })
  const results = await Promise.all(Array.from({ length: 30 }, () => e.execute({ model: 'x' })))
  const oks = results.filter((r) => r.kind === 'ok').length
  check('30/30 resolved ok under burst', oks === 30, `ok=${oks}, upstream rejections absorbed=${rejected}`)
  check('no result is 429-shaped', results.every((r) => r.kind !== ('429' as never)))
}

console.log('--- test 7: cadence-gated lane (402 "Free limit", 5s cadence) parks and resubmits ---')
{
  // upstream: first call 402s with the free-limit body, next call succeeds
  let hits = 0
  const call: UpstreamCall = async () => {
    hits++
    if (hits === 1) {
      return { status: 402, raw: '', text: '{"error":{"message":"Free limit reached: 1 reply every 5 sec"}}', json: async () => ({}) }
    }
    return { status: 200, raw: '', text: '{"ok":true}', json: async () => ({ ok: true, hit: hits }) }
  }
  const e = new Never429({ retryBudgetMs: 15_000 })
  e.register({ name: 'cad', call, cadenceSec: 5, cadenceMatch: /Free limit reached/ })
  let parked = 0
  e.on('cadence-parked', () => parked++)
  const t0 = Date.now()
  const r = await e.execute({ model: 'x' })
  const took = Date.now() - t0
  check('resolves ok after cadence park', r.kind === 'ok', r.kind === 'ok' ? `hits=${hits} parked=${parked} took=${took}ms` : JSON.stringify(r))
  check('parked ~5s per cadence', took >= 4_500, `took=${took}ms`)
  check('no 429 surfaced', r.kind !== ('429' as never))
}

console.log('--- test 8: 3 concurrent on a 5s-cadence lane → all ok, staggered, zero 429 ---')
{
  // upstream 402s any call within 5s of the last success
  let lastOk = 0
  const call: UpstreamCall = async () => {
    if (Date.now() - lastOk < 4_000) {
      return { status: 402, raw: '', text: '{"error":{"message":"Free limit reached: 1 reply every 5 sec"}}', json: async () => ({}) }
    }
    lastOk = Date.now()
    return { status: 200, raw: '', text: '{"ok":true}', json: async () => ({ ok: true }) }
  }
  const e = new Never429({ maxConcurrent: 3, retryBudgetMs: 40_000 })
  e.register({ name: 'cad2', call, cadenceSec: 5, cadenceMatch: /Free limit reached/ })
  const t0 = Date.now()
  const rs = await Promise.all([e.execute({ i: 1 }), e.execute({ i: 2 }), e.execute({ i: 3 })])
  const oks = rs.filter((r) => r.kind === 'ok').length
  const took = Date.now() - t0
  check('3/3 ok via shared cadence meter', oks === 3, `oks=${oks} took=${took}ms`)
  check('no result is 429-shaped', rs.every((r) => r.kind !== ('429' as never)))
}

console.log('--- test 9: maxLaneConcurrent=1 serializes without deadlock ---')
{
  // lane that tracks concurrent entries; if >1 ever, it fails the requests
  let concurrent = 0
  let maxConcurrent = 0
  let okCount = 0
  const call: UpstreamCall = async () => {
    concurrent++
    maxConcurrent = Math.max(maxConcurrent, concurrent)
    await new Promise((r) => setTimeout(r, 50))
    concurrent--
    okCount++
    return { status: 200, raw: '', text: '{"ok":true}', json: async () => ({ ok: true }) }
  }
  const e = new Never429({ maxConcurrent: 6, retryBudgetMs: 30_000 })
  e.register({ name: 'serial', call, maxLaneConcurrent: 1 })
  const t0 = Date.now()
  const rs = await Promise.all(Array.from({ length: 6 }, () => e.execute({ model: 'x' })))
  const oks = rs.filter((r) => r.kind === 'ok').length
  check('6/6 ok on serialized lane', oks === 6, `oks=${oks} took=${Date.now() - t0}ms`)
  check('lane never saw >1 in flight', maxConcurrent === 1, `maxConcurrent=${maxConcurrent}`)
  check('every call succeeded (no starvation)', okCount === 6, `calls=${okCount}`)
}

console.log('--- test 19 (v4.0): hedged racing — first 200 wins, loser aborted ---')
{
  // fast lane answers in 20ms, slow lane in 200ms: the fast one must win,
  // the loser must be aborted (its signal fired), and the race must count.
  let slowAborted = false
  const fast: UpstreamCall = async () => {
    await new Promise((r) => setTimeout(r, 20))
    return { status: 200, raw: '', text: '{"lane":"fast"}', json: async () => ({ lane: 'fast' }) }
  }
  const slow: UpstreamCall = async (_body, signal) => {
    await new Promise((r) => setTimeout(r, 200))
    if (signal?.aborted) { slowAborted = true; throw new Error('aborted') }
    return { status: 200, raw: '', text: '{"lane":"slow"}', json: async () => ({ lane: 'slow' }) }
  }
  const e = new Never429({ maxConcurrent: 6, retryBudgetMs: 5_000, race: true })
  e.register({ name: 'slow', call: slow, weight: 100 }) // heavier weight = first in chain
  e.register({ name: 'fast', call: fast, weight: 10 })
  const t0 = Date.now()
  const r = await e.execute({ model: 'x' })
  const took = Date.now() - t0
  check('race resolves ok from the fast lane', r.kind === 'ok' && (r as any).lane === 'fast', JSON.stringify(r).slice(0, 80))
  check('race counted', e.stats().racesWon >= 1, `racesWon=${e.stats().racesWon}`)
  check('race beat the slow lane (took < 200ms)', took < 200, `took=${took}ms`)
  // wait for the slow racer to notice its abort
  await new Promise((r2) => setTimeout(r2, 250))
  check('loser aborted via signal', slowAborted, `slowAborted=${slowAborted}`)
  // noRace lane never joins a race: with only ONE race-capable lane, racing
  // silently skips and the sequential path serves
  const e2 = new Never429({ maxConcurrent: 6, retryBudgetMs: 5_000, race: true })
  e2.register({ name: 'cli', call: fast, noRace: true })
  e2.register({ name: 'http', call: fast })
  const r2 = await e2.execute({ model: 'x' })
  check('single-racer pool serves sequentially (no crash)', r2.kind === 'ok', `racesWon=${e2.stats().racesWon}`)
}

// ---------------------------------------------------------------------------
console.log('--- test 12 (v4.2): 402 body stating a HUGE window parks ≤ 120s ---')
{
  // live-caught: anonymous tier's 402 said "Retry after 2903s" → the primary
  // free lane cooled for 48 minutes while the bucket refills every ~45s.
  const call: UpstreamCall = async () => ({
    status: 402,
    raw: 'content-type: application/json',
    text: 'Free limit reached. Retry after 2903s, or get unlimited replies...',
    json: async () => ({}),
  })
  const e = new Never429({ retryBudgetMs: 1_500 })
  e.register({ name: 'anon402', call, cooldownMs: 10, cadenceSec: 45, cadenceMatch: /Free limit reached|FREE_LIMIT/i })
  const r = await e.execute({ model: 'x' })
  // the request itself overloads (budget 1.5s < park) — the assertion is the
  // LANE STATE: cooling must be capped at ≤120s, not 2903s
  const lanes = e.stats().lanes as Array<{ name: string; cooling: number }>
  const anon = lanes.find((l) => l.name === 'anon402')
  check('402 huge stated window → park capped at ≤120s', !!anon && anon.cooling <= 120, `cooling=${anon?.cooling}s (was 2903s uncapped); result=${r.kind}`)
}

// ---------------------------------------------------------------------------
console.log('--- test 13 (v4.2): soft-storm memory parks the lane engine-wide ---')
{
  // 4 soft-400s inside 60s (across DIFFERENT requests) → the lane parks 45s
  // engine-wide, so the next request skips it immediately instead of burning
  // attempts + backoffs on a storming upstream (t74 live-catch: 212 soft-400s).
  let hits = 0
  const call: UpstreamCall = async () => {
    hits++
    return { status: 400, raw: 'content-type: application/json', text: 'Invalid model or alias: openai/gpt-6-luna:classic', json: async () => ({}) }
  }
  const okCall: UpstreamCall = async () => ({ status: 200, raw: '', json: async () => ({ choices: [] }) })
  const e = new Never429({ retryBudgetMs: 3_000 })
  e.register({ name: 'stormy', call, cooldownMs: 1, softErrors: [{ status: 400, match: /Invalid model or alias/i }] })
  e.register({ name: 'healthy', call: okCall, cooldownMs: 1 })
  let storms = 0
  e.on('soft-storm-parked', () => storms++)
  // four SEQUENTIAL requests spaced just past the tiny cooldown, each burning
  // attempts on the storming lane — the 4th DISTINCT soft hit parks it
  for (let i = 0; i < 4; i++) {
    await e.execute({ model: 'x' })
    await new Promise((r) => setTimeout(r, 30))
  }
  const lanes = e.stats().lanes as Array<{ name: string; cooling: number }>
  const stormy = lanes.find((l) => l.name === 'stormy')
  check('4 soft hits in 60s → engine-wide 45s park', storms === 1 && !!stormy && stormy.cooling >= 40, `storms=${storms}, stormy cooling=${stormy?.cooling}s, hits=${hits}`)
  // the parked lane is skipped: the very next request must be served by healthy
  const before = hits
  const r = await e.execute({ model: 'x' })
  check('parked lane skipped → healthy lane serves immediately', r.kind === 'ok' && hits === before, `hits unchanged=${hits === before}, result=${r.kind}`)
}

console.log(`\nENGINE PROOF: ${pass} pass, ${fail} fail`)
process.exit(fail === 0 ? 0 : 1)
