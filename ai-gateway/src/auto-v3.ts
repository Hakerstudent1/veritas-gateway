// ===========================================================================
// auto-v3.ts — AUTO v4 intelligence layer for the Express gateway (VERITAS).
//
// The layer that makes routing ANSWER-AWARE, not just lane-aware:
//   XV (executed verification) — safe arithmetic parser computes ground
//     truth in-process; a wrong lane answer physically cannot ship.
//   CONSENSUS BOARD — non-executable math/reasoning turns vote across
//     lanes; majority wins, divergence falls to the strongest lane,
//     disclosed.
//   LEARNING LOOP — every XV verdict and consensus vote updates a
//     persistent per-lane capability score; the chain() order learns from
//     live traffic (wrong lanes sink, proven lanes rise). No more blind
//     trust in static weights.
//
// v4.0 OPERATOR DECISION: the verified-answer cache is REMOVED by design.
// The operator explicitly does not want answers stored for fast re-serving
// (storage waste, and fresh generation is preferred). Only the per-lane
// capability scores persist (a handful of rows of routing telemetry).
// ===========================================================================
import { DatabaseSync } from 'node:sqlite'

const DB_PATH = process.env.GATEWAY_DB || '/home/z/my-project/db/custom.db'
const db = new DatabaseSync(DB_PATH)

db.exec(`
-- v4.0: the verified-answers cache is dropped by operator decision (no
-- stored answers — fresh generation only). Existing rows are deleted and
-- the storage reclaimed at boot.
DROP TABLE IF EXISTS v3_verified_answers;
CREATE TABLE IF NOT EXISTS v3_lane_scores (
  lane TEXT NOT NULL,
  capability TEXT NOT NULL,       -- 'math' | 'reasoning' | 'general'
  score REAL NOT NULL DEFAULT 50, -- 0..100, EMA-updated from live verdicts
  samples INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (lane, capability)
);
-- v3.2 migration (live-caught in t62): older DBs had PRIMARY KEY(lane) alone,
-- so a lane earning BOTH math and reasoning scores threw a UNIQUE constraint
-- error and the learning loop died mid-turn ("intelligence-error" header).
-- Rebuild with the composite key, preserving existing rows.
DROP TABLE IF EXISTS v3_lane_scores_v2;
CREATE TABLE v3_lane_scores_v2 (
  lane TEXT NOT NULL,
  capability TEXT NOT NULL,
  score REAL NOT NULL DEFAULT 50,
  samples INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (lane, capability)
);
INSERT OR IGNORE INTO v3_lane_scores_v2 (lane, capability, score, samples, updated_at)
  SELECT lane, capability, score, samples, updated_at FROM v3_lane_scores;
DROP TABLE v3_lane_scores;
ALTER TABLE v3_lane_scores_v2 RENAME TO v3_lane_scores;
`)

// ---------------------------------------------------------------------------
// §1 SAFE ARITHMETIC PARSER — hand-written Pratt parser, no eval. Hostile
// input can only produce a number or null. Guards: multi-dot numbers, div
// by zero, trailing junk. Percent suffix = /100 rate.
// ---------------------------------------------------------------------------
type Tok = { t: 'num'; v: number } | { t: 'op'; v: string } | { t: 'par'; v: '(' | ')' }

function tokenize(src: string): Tok[] | null {
  const toks: Tok[] = []
  let i = 0
  const s = src.replace(/\u00d7/g, '*').replace(/\u00f7/g, '/').replace(/,/g, '')
  while (i < s.length) {
    const c = s[i]
    if (c === ' ') { i++; continue }
    if (/[0-9.]/.test(c)) {
      let j = i
      while (j < s.length && /[0-9.]/.test(s[j])) j++
      const raw = s.slice(i, j)
      if ((raw.match(/\./g) ?? []).length > 1) return null
      const v = Number(raw)
      if (!Number.isFinite(v)) return null
      toks.push({ t: 'num', v })
      i = j
      if (s[j] === '%') { toks[toks.length - 1] = { t: 'num', v: v / 100 }; i++ }
      continue
    }
    if ('+-*/^'.includes(c)) { toks.push({ t: 'op', v: c }); i++; continue }
    if (c === '(' || c === ')') { toks.push({ t: 'par', v: c }); i++; continue }
    return null
  }
  return toks.length > 0 ? toks : null
}

export function safeArith(text: string): number | null {
  const toks = tokenize(text)
  if (!toks) return null
  let pos = 0
  const peek = () => toks[pos]
  const parsePrimary = (): number | null => {
    const t = peek()
    if (!t) return null
    if (t.t === 'op' && (t.v === '-' || t.v === '+')) {
      pos++
      const inner = parsePow()
      if (inner === null) return null
      return t.v === '-' ? -inner : inner
    }
    if (t.t === 'num') { pos++; return t.v }
    if (t.t === 'par' && t.v === '(') {
      pos++
      const v = parseAdd()
      const close = peek()
      if (v === null || !close || close.t !== 'par' || close.v !== ')') return null
      pos++
      return v
    }
    return null
  }
  const parsePow = (): number | null => {
    const base = parsePrimary()
    if (base === null) return null
    const t = peek()
    if (t && t.t === 'op' && t.v === '^') {
      pos++
      const rhs = parsePow()
      if (rhs === null) return null
      return Math.pow(base, rhs)
    }
    return base
  }
  const parseMul = (): number | null => {
    let left = parsePow()
    if (left === null) return null
    for (;;) {
      const t = peek()
      if (t && t.t === 'op' && (t.v === '*' || t.v === '/' || t.v === '%')) {
        pos++
        const right = parsePow()
        if (right === null) return null
        if ((t.v === '/' || t.v === '%') && right === 0) return null
        left = t.v === '*' ? left * right : t.v === '/' ? left / right : left % right
      } else break
    }
    return left
  }
  const parseAdd = (): number | null => {
    let left = parseMul()
    if (left === null) return null
    for (;;) {
      const t = peek()
      if (t && t.t === 'op' && (t.v === '+' || t.v === '-')) {
        pos++
        const right = parseMul()
        if (right === null) return null
        left = t.v === '+' ? left + right : left - right
      } else break
    }
    return left
  }
  const v = parseAdd()
  return pos === toks.length && v !== null && Number.isFinite(v) ? v : null
}

// ---------------------------------------------------------------------------
// §2 XV — extract the final askable computation from a turn, verify answers.
// ---------------------------------------------------------------------------
export interface XvAsk { expr: string; truth: number; expect: string }

// word-problem percentage chains: "costs $80, discounted 15%, then 10% tax"
// -> executable 80*(1-0.15)*(1+0.1). The t56/t58/t60 percent-tax failure class:
// prose buries the computation, lanes answer 68.2, and no direct-arithmetic
// run exists for XV to engage. This builds the expression from the words.
function wordProblemExpr(text: string): XvAsk | null {
  const t = text.toLowerCase()
  const price = /(?:costs?|price(?: of)?|worth)\s*\$?\s*([\d,]+(?:\.\d+)?)/.exec(t)
  const disc = /discount(?:ed)?(?:\s+by|\s+of)?\s*([\d.]+)\s*%/.exec(t)
  const tax = /([\d.]+)\s*%\s*(?:sales\s*)?tax/.exec(t)
  if (price && disc) {
    const P = Number(price[1].replace(/,/g, ''))
    const d = Number(disc[1]) / 100
    if (Number.isFinite(P) && P > 0 && d > 0 && d < 1) {
      let expr = `${P}*(1-${d})`
      let truth = P * (1 - d)
      if (tax) {
        const x = Number(tax[1]) / 100
        if (x > 0 && x < 1) { expr += `*(1+${x})`; truth *= 1 + x }
      }
      if (Number.isFinite(truth) && truth > 0) return { expr, truth, expect: String(Number(truth.toFixed(6))) }
    }
  }
  const ofm = /([\d.]+)\s*%\s*of\s*\$?\s*([\d,]+(?:\.\d+)?)/.exec(t)
  if (ofm) {
    const x = Number(ofm[1])
    const Y = Number(ofm[2].replace(/,/g, ''))
    const truth = (x / 100) * Y
    if (Number.isFinite(truth) && Y > 0) return { expr: `(${x}/100)*${Y}`, truth, expect: String(Number(truth.toFixed(6))) }
  }
  // v3.2 — unit-price totals: "buys 5 notebooks at $3.50 each" -> 5*3.50
  const unitPrice = /(?:buys?|purchases?|orders?|sells?)\s*(\d+)\s*[\w-]*(?:at|for|costing)\s*\$?\s*([\d,]+(?:\.\d+)?)\s*(?:each|per item|apiece)?/.exec(t)
    ?? /(\d+)\s*(?:items?|units?|boxes|apples|tickets|notebooks?|books|shirts?)\s*at\s*\$?\s*([\d,]+(?:\.\d+)?)\s*each/.exec(t)
  if (unitPrice && !/per\s*(?:hour|day|week|month|year|km|mile)/.test(t)) {
    const N = Number(unitPrice[1]), P = Number(unitPrice[2].replace(/,/g, ''))
    const truth = N * P
    if (Number.isInteger(N) && N > 0 && N < 100000 && P > 0 && Number.isFinite(truth)) {
      return { expr: `${N}*${P}`, truth, expect: String(Number(truth.toFixed(6))) }
    }
  }
  // v3.2 — speed*distance/time: "travels at 60 km/h for 3.5 hours" -> 60*3.5
  const spd = /(?:at|speed of)\s*([\d.]+)\s*(?:km\/h|kph|mph|kmh)\s*(?:for|for\s*the\s*next)\s*([\d.]+)\s*(?:hours?|hrs?)/.exec(t)
  if (spd) {
    const R = Number(spd[1]), T = Number(spd[2])
    const truth = R * T
    if (R > 0 && T > 0 && Number.isFinite(truth)) return { expr: `${R}*${T}`, truth, expect: String(Number(truth.toFixed(6))) }
  }
  // v3.2 — simple interest total: "$5000 invested at 4% annual interest for
  // 3 years" -> 5000*(1+0.04*3). "is invested at" must match too — the old
  // atom failed on the passive voice (live-caught by t64).
  const si = /([\d,]+(?:\.\d+)?)\s*(?:is\s+)?(?:invested|borrowed|deposited|lent)?\s*(?:at)\s*([\d.]+)\s*%\s*(?:annual(?:ly)?\s*)?(?:interest|rate).*?(?:for|over)\s*([\d.]+)\s*years?/.exec(t)
    ?? /([\d,]+(?:\.\d+)?)\s*(?:at|invested at|borrowed at)\s*([\d.]+)\s*%\s*(?:annual(?:ly)?\s*)?(?:interest|rate).*?(?:for|over)\s*([\d.]+)\s*years?/.exec(t)
  if (si && /interest/.test(t) && /total|amount|worth|owe|pay back|repay/i.test(t)) {
    const P = Number(si[1].replace(/,/g, '')), r = Number(si[2]) / 100, y = Number(si[3])
    const truth = P * (1 + r * y)
    if (P > 0 && r > 0 && r < 1 && y > 0 && y < 100 && Number.isFinite(truth)) {
      return { expr: `${P}*(1+${r}*${y})`, truth, expect: String(Number(truth.toFixed(6))) }
    }
  }
  // v3.3 — REVERSE PERCENT: "96 is 120% of what number?" -> 96/1.2.
  // The classic inversion trap: weak lanes answer 115.2 (96*1.2) instead of
  // 80. The "is X% of WHAT" phrasing is the discriminator.
  const rev = /([\d,]+(?:\.\d+)?)\s*(?:is|equals?)\s*([\d.]+)\s*%\s*of\s*(?:what|which)\s*number\??/i.exec(t)
    ?? /what number is\s*([\d.]+)\s*%\s*of\s*([\d,]+(?:\.\d+)?)\s*\??/i.exec(t) // careful: this is FORWARD (what is X% of Y) — handled below if unambiguous
  if (rev && /of\s*(?:what|which)/i.test(t)) {
    const A = Number(rev[1].replace(/,/g, '')), p = Number(rev[2])
    if (A > 0 && p > 0 && Number.isFinite(A / (p / 100))) {
      return { expr: `${A}/(${p}/100)`, truth: A / (p / 100), expect: String(Number((A / (p / 100)).toFixed(6))) }
    }
  }
  // v3.3 — PERCENT CHANGE: "from 80 to 100, what percent increase" -> (100-80)/80*100
  // two phrasings, normalized to (dir, from, to) before computing
  let pchg: { dir: string; from: number; to: number } | null = null
  const pc1 = /from\s*([\d,]+(?:\.\d+)?)\s*to\s*([\d,]+(?:\.\d+)?)\s*,?\s*what(?:'s| is)?\s*(?:the\s*)?percent\s*(increase|decrease|change)/.exec(t)
  if (pc1) pchg = { dir: pc1[3], from: Number(pc1[1].replace(/,/g, '')), to: Number(pc1[2].replace(/,/g, '')) }
  if (!pchg) {
    const pc2 = /what(?:'s| is)?\s*the\s*percent\s*(increase|decrease|change)\s*from\s*([\d,]+(?:\.\d+)?)\s*to\s*([\d,]+(?:\.\d+)?)/.exec(t)
    if (pc2) pchg = { dir: pc2[1], from: Number(pc2[2].replace(/,/g, '')), to: Number(pc2[3].replace(/,/g, '')) }
  }
  if (pchg && pchg.from > 0 && Number.isFinite(pchg.to) && pchg.to !== pchg.from) {
    const { dir, from, to } = pchg
    // direction consistency: "decrease" with to>from would be a misparse — skip
    if ((dir === 'increase' && to > from) || (dir === 'decrease' && to < from) || dir === 'change') {
      const truth = ((to - from) / from) * 100
      return { expr: `(${to}-${from})/${from}*100`, truth, expect: String(Number(truth.toFixed(6))) }
    }
  }
  // v3.3 — AVERAGE: "average of 12, 15, 18, 21" -> (12+15+18+21)/4.
  // Capture the WHOLE number-list run after "average", then extract numbers
  // from it — robust to commas, "and", spaces (a single [\d,]+ atom eats
  // trailing commas and stops the list, live-caught by t64).
  if (/average|mean/i.test(t)) {
    const avgRun = /average\s*(?:of|for|is)?\s*((?:[\d,]+(?:\.\d+)?[\s,]*(?:and)?[\s,]*)+)/.exec(t)
    if (avgRun) {
      const nums = avgRun[1].match(/\d+(?:\.\d+)?/g)?.map(Number) ?? []
      if (nums.length >= 2 && nums.length < 32 && nums.every((n) => Number.isFinite(n))) {
        const sum = nums.reduce((a, b) => a + b, 0)
        const truth = sum / nums.length
        return { expr: `(${nums.join('+')})/${nums.length}`, truth, expect: String(Number(truth.toFixed(6))) }
      }
    }
  }
  // v3.3 — WORK RATE: "A alone 6h, B alone 3h, together?" -> 1/(1/6+1/3)
  const wr = /([\d.]+)\s*(?:hours?|hrs?)\s*,?\s*(?:and\s*)?b\s*(?:alone\s*)?(?:takes?|in)\s*([\d.]+)\s*(?:hours?|hrs?)/.exec(t)
    ?? /a\s*(?:takes?|can)\s*([\d.]+)\s*(?:hours?|hrs?)[\s,]*.*?b\s*(?:takes?|can)\s*([\d.]+)\s*(?:hours?|hrs?)/.exec(t)
  if (wr && /(together|both|combined)/.test(t) && !/alone/.test(t.replace(/a\s*alone|b\s*alone/g, ''))) {
    const a = Number(wr[1]), b = Number(wr[2])
    if (a > 0 && b > 0 && a < 1000 && b < 1000) {
      const truth = 1 / (1 / a + 1 / b)
      if (Number.isFinite(truth) && truth > 0) {
        return { expr: `1/(1/${a}+1/${b})`, truth, expect: String(Number(truth.toFixed(6))) }
      }
    }
  }
  // v3.3 — TIME CONVERSION: "how many minutes in 2.5 hours" -> 2.5*60
  const tc = /how many\s*(minutes?|mins?|seconds?|secs?|hours?|hrs?|days?)\s*(?:are\s*)?in\s*([\d.]+)\s*(minutes?|mins?|seconds?|secs?|hours?|hrs?|days?)/.exec(t)
  if (tc) {
    const unitIn: Record<string, number> = { minute: 60, min: 60, second: 1, sec: 1, hour: 3600, hr: 3600, day: 86400 }
    const target = unitIn[tc[1].replace(/s$/, '')], source = unitIn[tc[3].replace(/s$/, '')]
    const N = Number(tc[2])
    if (target && source && N > 0 && Number.isFinite(N * source / target)) {
      const truth = (N * source) / target
      return { expr: `${N}*${source}/${target}`, truth, expect: String(Number(truth.toFixed(6))) }
    }
  }
  // v3.3 — TWO VARIABLE LINEAR: "sum is 25, difference is 7, larger?" ->
  // (25+7)/2. The verb between sum and difference varies ("have a sum of X
  // and a difference of Y", "sum is X while difference is Y") — anchor on
  // the number-bearing phrases, not the connective.
  const linA = /sum\s*(?:of|is|equals)?\s*([\d.]+)/.exec(t)
  const linB = /difference\s*(?:of|is|equals)?\s*([\d.]+)/.exec(t)
  if (linA && linB && /larger|bigger|greater/i.test(t)) {
    const S = Number(linA[1]), D = Number(linB[1])
    if (S > 0 && D >= 0 && D <= S && Number.isFinite((S + D) / 2)) {
      return { expr: `(${S}+${D})/2`, truth: (S + D) / 2, expect: String(Number(((S + D) / 2).toFixed(6))) }
    }
  }
  return null
}

export function xvExtract(text: string): XvAsk | null {
  const runs = text.match(/[-(]?\d[\d\s.,%()\u00d7\u00f7+\-*/^]*\d|\d/g)
  if (!runs || runs.length === 0) return null
  const tail = runs.slice(-3).sort((a, b) => b.length - a.length)
  for (const cand of tail) {
    const cleaned = cand.trim().replace(/[?,.;:!]+$/g, '').trim()
    if (!/[+\-*/^%\u00d7\u00f7]/.test(cleaned)) continue
    if (cleaned.length > 120) continue
    // v3.3 ID/TIMESTAMP GUARD (live-caught by t65 stress): a bare "1797699252874-5"
    // from "Instance 1797699252874-5" is NOT arithmetic — it's an identifier.
    // Rule: in a +-only run, an operand >= 6 digits with another >= 6 digits
    // alongside, or any operand >= 13 digits, is an ID, not a number to compute.
    const operandsAll = cleaned.match(/\d+(?:\.\d+)?/g) ?? []
    const onlyAddSub = !/[*\/^%\u00d7\u00f7(]/.test(cleaned)
    if (operandsAll.some((o) => o.replace('.', '').length >= 13)) continue
    if (onlyAddSub && operandsAll.filter((o) => o.replace('.', '').length >= 6).length >= 1 && operandsAll.length >= 2 && operandsAll.every((o) => Number(o) >= 100000)) continue
    // year-range guard: "1990-2020" in a +-only expression is a range
    const operands = operandsAll
    if (onlyAddSub && operands.some((o) => { const v = Number(o); return v >= 1000 && v <= 2100 && Number.isInteger(v) })) continue
    const truth = safeArith(cleaned)
    if (truth === null) continue
    return { expr: cleaned, truth, expect: String(Number(truth.toFixed(6))) }
  }
  return wordProblemExpr(text)
}

export function answerNumber(text: string): number | null {
  const m = text.replace(/,/g, '').match(/-?\d+(?:\.\d+)?(?:\s*[eE][+-]?\d+)?/g)
  if (!m || m.length === 0) return null
  const v = Number(m[m.length - 1])
  return Number.isFinite(v) ? v : null
}

export interface XvVerdict {
  fired: boolean
  outcome: 'xv-pass' | 'xv-fixed' | 'xv-let-pass' | null
  expr?: string
  truth?: number
  got?: number | null
  detail: string
}

export function xvCheck(text: string, answer: string): XvVerdict {
  const ask = xvExtract(text)
  if (!ask) return { fired: false, outcome: null, detail: 'no executable arithmetic' }
  const got = answerNumber(answer)
  if (got === null) {
    return { fired: true, outcome: 'xv-let-pass', expr: ask.expr, truth: ask.truth, got: null, detail: `ask ${ask.expr}=${ask.truth}, lane answered no number` }
  }
  const tol = Math.max(0.01, Math.abs(ask.truth) * 1e-6)
  if (Math.abs(got - ask.truth) <= tol) {
    return { fired: true, outcome: 'xv-pass', expr: ask.expr, truth: ask.truth, got, detail: `lane answer ${got} == truth ${ask.truth} (executed)` }
  }
  return { fired: true, outcome: 'xv-fixed', expr: ask.expr, truth: ask.truth, got, detail: `lane answer ${got} != truth ${ask.truth} — WRONG, intercept` }
}

// ---------------------------------------------------------------------------
// §3 YES/NO extraction for binary questions (board voting).
// ---------------------------------------------------------------------------
export function yesNoOf(text: string): boolean | null {
  const m = /\b(yes|no)\b/i.exec(text.trim())
  if (!m) return null
  if (text.trim().length > 300) return null
  return /^y/i.test(m[1])
}

// ---------------------------------------------------------------------------
// §4 (REMOVED v4.0) — verified-answer cache deleted by operator decision:
// answers are never stored; every turn is freshly generated. Speed comes
// from hedged lane racing instead (see never429.ts), not from storage.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// §5 LEARNING LOOP — persistent per-lane capability scores, EMA-updated.
//   xv-pass / consensus-winner  → score += (100 - score) * 0.15   (fast rise)
//   xv-fixed / outvoted         → score *= 0.60                    (fast sink)
// chain() reads these: a lane that measured wrong on math sinks below a
// lane that proved itself. Learning is per-capability and evidence-based.
// ---------------------------------------------------------------------------
export type LaneCap = 'math' | 'reasoning' | 'general'

export function laneLearn(lane: string, capability: LaneCap, good: boolean): void {
  const now = Date.now()
  const row = db.prepare('SELECT score, samples FROM v3_lane_scores WHERE lane = ? AND capability = ?').get(lane, capability) as any
  if (!row) {
    db.prepare('INSERT INTO v3_lane_scores (lane, capability, score, samples, updated_at) VALUES (?, ?, ?, 1, ?)')
      .run(lane, capability, good ? 70 : 30, now)
    return
  }
  const score = good ? row.score + (100 - row.score) * 0.15 : row.score * 0.6
  db.prepare('UPDATE v3_lane_scores SET score = ?, samples = samples + 1, updated_at = ? WHERE lane = ? AND capability = ?')
    .run(Math.round(score * 10) / 10, now, lane, capability)
}

export function laneScore(lane: string, capability: LaneCap): number | null {
  const row = db.prepare('SELECT score FROM v3_lane_scores WHERE lane = ? AND capability = ?').get(lane, capability) as any
  return row ? row.score : null
}

export function laneScoresAll(): Array<{ lane: string; capability: string; score: number; samples: number }> {
  return (db.prepare('SELECT lane, capability, score, samples FROM v3_lane_scores ORDER BY score DESC').all() as any[])
    .map((r) => ({ lane: r.lane, capability: r.capability, score: r.score, samples: r.samples }))
}

// ---------------------------------------------------------------------------
// §6 BOARD VOTE — majority over candidates; text signatures normalized.
// ---------------------------------------------------------------------------
export interface VoteCandidate {
  lane: string
  model: string
  answer: string
  num: number | null
  yes: boolean | null
}

function voteSignature(c: VoteCandidate): string {
  if (c.num !== null) return `num:${Number(c.num.toFixed(6))}`
  if (c.yes !== null) return `yes:${c.yes}`
  const a = c.answer.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)
  return `txt:${a}`
}

export interface ConsensusOutcome {
  winner: VoteCandidate | null
  votes: number
  mode: 'consensus-2of3' | 'consensus-tiebreak-strong' | 'no-consensus'
  detail: string
}

export function voteBoard(board: VoteCandidate[], strongest: VoteCandidate): ConsensusOutcome {
  const sigs = new Map<string, { c: VoteCandidate; n: number }>()
  for (const c of board) {
    const s = voteSignature(c)
    const cur = sigs.get(s)
    if (cur) cur.n++
    else sigs.set(s, { c, n: 1 })
  }
  let best: { c: VoteCandidate; n: number } | null = null
  for (const v of sigs.values()) if (!best || v.n > best.n) best = v
  const need = Math.max(2, Math.ceil((board.length + 1) / 2))
  if (best && best.n >= need) {
    return { winner: best.c, votes: best.n, mode: 'consensus-2of3', detail: `${best.n}/${board.length} lanes agreed on "${voteSignature(best.c)}" (winner: ${best.c.lane})` }
  }
  return { winner: strongest, votes: 1, mode: 'consensus-tiebreak-strong', detail: `${board.length} lanes diverged — strongest measured lane (${strongest.lane}) answer ships, disclosed` }
}

// ---------------------------------------------------------------------------
// §7 TURN PLANNER — decides which mechanisms a turn activates.
// ---------------------------------------------------------------------------
export interface V3Plan {
  useXv: boolean
  useBoard: boolean
  caps: string[]
}

export function planV3(messages: Array<{ role: string; content: unknown }>): V3Plan {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user')
  const text = typeof lastUser?.content === 'string' ? lastUser?.content : String(lastUser?.content ?? '')
  const lower = text.toLowerCase()
  const isMath = /\d+\s*[\*\/+\^]\s*\d+|\d+\s*%|percent|average|discount|\btax\b|total cost|final price|how much.*cost|\bprice\b.*dollar|km\/h|calculate|compute/i.test(text)
  const isReasoning = /\b(conclude|therefore|syllogism|premise|infer|logical|if all|some.*are|all.*are)\b/i.test(lower)
  // v4.2 TRAP CLASSIFIER (t74 live-catch): classic inversion traps — bat-ball
  // splits, "total + difference" word problems — answer the TOTAL (1100)
  // instead of the asked quantity (50). My bench phrasing carried NEITHER the
  // math nor the reasoning keywords, so the turn shipped plain and the trap
  // answer went out unvoted. Any total/difference framing is a reasoning board
  // turn now — the persona voters (skeptical logician) break the trap.
  const isTrap = /\b(total|combined|altogether|sum)\b/i.test(lower) && /\b(more than|less than|older|younger|cheaper|taller|heavier|fewer)\b/i.test(lower)
  const isCode = /\b(function|def |code|python|javascript|typescript|sql|regex)\b/i.test(lower)
  const ask = xvExtract(text)
  const hasArith = ask !== null
  // a complex expression (parens/mul/div/pct) is a computation regardless of
  // keywords — "what is 80*(1-0.15)*1.10?" must verify even without the word
  // "calculate". Simple "1-2" ranges still need the keyword gate.
  const isComplex = ask ? /[*/^%()]/.test(ask.expr) : false
  return {
    useXv: hasArith && (isMath || isComplex),
    useBoard: !hasArith && (isMath || isReasoning || isTrap) && !isCode,
    caps: [...new Set([...(isMath ? ['math'] : []), ...(isReasoning || isTrap ? ['reasoning'] : []), 'general'])],
  }
}

// ---------------------------------------------------------------------------
// §8 v3.2 — BINARY QUESTION DETECTION (yes/no contracts + self-consistency)
// ---------------------------------------------------------------------------
export function isBinaryQuestion(text: string): boolean {
  const t = text.toLowerCase().trim()
  if (t.length > 600) return false
  // yes/no questions in English START with an auxiliary verb
  if (/^(is|are|was|were|does|do|did|can|could|will|would|should|has|have|had|am|may|might|must)\b/.test(t)) return true
  // or explicitly ask whether a conclusion follows
  return /\b(can|could|do|does|did|would|should)\b[^.?!]*\b(conclude|follow|infer|imply|necessarily)\b/.test(t)
    || /\bis it (true|correct|valid)\b/.test(t)
}

// ---------------------------------------------------------------------------
// §9 v3.2 — SELF-CONSISTENCY — majority-of-N over samples from ONE lane
// (the single-lane quorum upgrade: when the pool is too thin for a board,
// sample the strongest lane N times; identical-majority wins, divergence
// is disclosed). Never invents a winner without a majority.
// ---------------------------------------------------------------------------
export interface SelfConsistencyOutcome {
  winner: string | null
  votes: number
  samples: number
  mode: 'self-consistency' | 'no-majority'
  detail: string
}

function sampleSignature(text: string): string | null {
  // the CONTRACT LINE (last line: "ANSWER: YES/NO" or "RESULT: <n>") is the
  // model's committed final answer — it wins over digits/words in prose
  // (t62 live-catch: syllogism samples voted as "num:4" because reasoning
  // prose contained a stray digit, burying the actual YES/NO verdict)
  const lastLine = text.trim().split('\n').pop() ?? ''
  const m = /answer:\s*(yes|no)/i.exec(lastLine)
  if (m) return `yes:${/^y/i.test(m[1])}`
  const num = answerNumber(text)
  if (num !== null) return `num:${Number(num.toFixed(6))}`
  const yn = yesNoOf(text)
  if (yn !== null) return `yes:${yn}`
  const a = text.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (a.length < 2) return null
  return `txt:${a.slice(0, 120)}`
}

export function selfConsistency(samples: Array<string>): SelfConsistencyOutcome {
  const sigs: Array<{ sig: string; text: string; n: number }> = []
  for (const s of samples) {
    const sig = sampleSignature(s)
    if (sig === null) continue
    const cur = sigs.find((x) => x.sig === sig)
    if (cur) cur.n++
    else sigs.push({ sig, text: s, n: 1 })
  }
  const valid = sigs.reduce((a, x) => a + x.n, 0)
  let best: { sig: string; text: string; n: number } | null = null
  for (const x of sigs) if (!best || x.n > best.n) best = x
  // strict majority (> half of VALID samples) — a tie discloses, never guesses
  if (best && valid >= 2 && best.n > valid / 2) {
    return { winner: best.text, votes: best.n, samples: valid, mode: 'self-consistency', detail: `${best.n}/${valid} samples agreed on "${best.sig}"` }
  }
  return { winner: null, votes: best?.n ?? 0, samples: valid, mode: 'no-majority', detail: valid < 2 ? 'fewer than 2 parseable samples' : `${sigs.length} divergent answers across ${valid} samples` }
}

// ---------------------------------------------------------------------------
// §10 v3.2 — BOARD PERSONAS — specialized system prompts per voter. A generic
// "answer this" second opinion carries the same blind spots as the primary;
// a persona primes different reasoning paths (diversity of thought, the
// same principle as temperature/nucleus diversity but semantic).
// ---------------------------------------------------------------------------
export const BOARD_PERSONAS = [
  'You are a careful mathematician. Check every numeric claim by recomputing it yourself, step by step. State the final answer plainly at the end.',
  'You are a skeptical logician. Test the reasoning for hidden assumptions and classic fallacies (inverse/converse errors, undistributed middles, conjunction traps). State the final answer plainly at the end.',
  'You are a precise literal reader. Answer ONLY from what the question literally states — no outside assumptions, no charitable inferences. State the final answer plainly at the end.',
] as const

// ---------------------------------------------------------------------------
// §12 v3.3 — FACTS/RESEARCH TURN CLASS — time-sensitive questions route to
// a web-grounded answer instead of a frozen-weights hallucination. Detected
// by time anchors ("latest", "in 2026", "who won ... yesterday") — the exact
// question class where flash-class single models guess and lose.
// ---------------------------------------------------------------------------
export function isFactsTurn(text: string): boolean {
  const t = text.toLowerCase()
  if (t.length > 2000) return false
  return /\b(latest|newest|current|recent|today|yesterday|this (?:week|month|year|quarter)|breaking|just (?:happened|released|announced)|right now|as of now|now,? (?:who|what|which)|live)\b/.test(t)
    || /\b(20[2-3]\d)\b/.test(t) && /\b(who|what|which|when|where|winner|price|score|released|announced|happen)\b/.test(t)
    || /\b(who (?:won|is) .*(?:championship|cup|league|election|series))\b/.test(t)
}

// ---------------------------------------------------------------------------
// §13 v3.3 — CODE-EXTRACTION — pull the fenced code block out of an answer
// so a syntax checker can validate it (execution-based verification for the
// code capability; a generation that does not compile is caught BEFORE ship).
// ---------------------------------------------------------------------------
export function extractCodeBlock(text: string): { lang: string; code: string } | null {
  // explicit fence with language tag wins
  const fence = /```([a-zA-Z+#-]*)\n([\s\S]*?)```/.exec(text)
  if (fence && fence[2].trim()) return { lang: (fence[1] || '').toLowerCase(), code: fence[2] }
  // bare fence
  const bare = /```([\s\S]*?)```/.exec(text)
  if (bare && bare[1].trim()) return { lang: '', code: bare[1] }
  return null
}

// ---------------------------------------------------------------------------
// §11 v3.2 — WHOLE-PARAMETERS PROFILE — max-quality sampling defaults per
// plan class. The gateway ships the FULL capability of the lane model: no
// silent truncation (max_tokens floor), deterministic math (temp 0), enough
// room to reason (2048+). Caller-specified values are always respected.
// ---------------------------------------------------------------------------
export interface ParamProfile {
  temperature: number
  maxTokens: number
  detail: string
}

export function paramProfile(plan: V3Plan, binary: boolean): ParamProfile {
  if (plan.useXv) return { temperature: 0, maxTokens: 2048, detail: 'xv: temp 0 (deterministic), 2048-token floor' }
  if (plan.useBoard && binary) return { temperature: 0.3, maxTokens: 2048, detail: 'board-binary: temp 0.3, ANSWER contract, self-consistency armed' }
  if (plan.useBoard) return { temperature: 0.4, maxTokens: 3072, detail: 'board: temp 0.4, persona voters, 3072-token floor' }
  if (plan.caps.includes('math')) return { temperature: 0.1, maxTokens: 2048, detail: 'math: temp 0.1, 2048-token floor' }
  if (plan.caps.includes('reasoning')) return { temperature: 0.3, maxTokens: 3072, detail: 'reasoning: temp 0.3, 3072-token floor' }
  return { temperature: 0.7, maxTokens: 4096, detail: 'general: temp 0.7, 4096-token floor' }
}
