// t57 — VERITAS unit proof: parser, XV extraction, board vote,
// learning loop (EMA scores). v4.0: cache tests removed with the cache itself.
// Run: npx tsx scripts/t57-veritas-units.ts
import {
  safeArith, xvExtract, xvCheck, answerNumber, yesNoOf, voteBoard,
  laneLearn, laneScore, laneScoresAll, planV3,
  type VoteCandidate,
} from '../src/auto-v3.js'

let pass = 0, fail = 0
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (ok) pass++; else fail++
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` — got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`)
}
const near = (name: string, got: number, want: number, tol = 1e-9) => {
  const ok = Math.abs(got - want) <= tol
  if (ok) pass++; else fail++
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` — got ${got} want ${want}`}`)
}

console.log('T57 VERITAS v3.1 UNIT PROOF')
console.log('--- §1 safe arithmetic parser ---')
near('precedence 17*23+456/8', safeArith('17*23+456/8')!, 448)
near('unary minus', safeArith('-3+10')!, 7)
near('power right-assoc', safeArith('2^3^2')!, 512)
near('parens', safeArith('(2+3)*4')!, 20)
near('percent rate', safeArith('80*(1-15%)*1.10'.replace('15%', '0.15'))!, 74.8, 1e-9)
eq('div by zero -> null', safeArith('5/0'), null)
eq('junk -> null', safeArith('hello world'), null)
eq('unbalanced -> null', safeArith('(2+3'), null)
near('comma thousands', safeArith('1,000*2')!, 2000)

console.log('--- §2 XV extraction + check ---')
near('final ask', xvExtract('What is 17*23 + 456/8? Reply with ONLY the number.')?.truth ?? NaN, 448)
eq('year range not arithmetic', xvExtract('What happened between 1990-2020 in tech?'), null)
eq('bare number no computation', xvExtract('The code is 7741'), null)
eq('xv-pass', xvCheck('What is 17*23 + 456/8?', '448').outcome, 'xv-pass')
eq('xv-fixed on wrong', xvCheck('What is 17*23 + 456/8?', '1023').outcome, 'xv-fixed')
eq('tolerance float', xvCheck('What is 0.1+0.2?', '0.3').outcome, 'xv-pass')

console.log('--- §3 answer + yes/no ---')
near('last number', answerNumber('steps give 15, then 20, so 35 total.')!, 35)
eq('yes', yesNoOf('YES. if all roses...'), true)
eq('no', yesNoOf('No, we cannot conclude that.'), false)

console.log('--- §4 board vote ---')
const mk = (lane: string, num: number | null): VoteCandidate => ({ lane, model: lane, answer: num !== null ? String(num) : '', num, yes: null })
eq('2of3 numeric', voteBoard([mk('a', 448), mk('b', 448), mk('c', 1023)], mk('a', 448)).mode, 'consensus-2of3')
eq('primary outvoted', voteBoard([mk('a', 1023), mk('b', 448), mk('c', 448)], mk('a', 1023)).winner?.num, 448)
eq('text consensus trim', voteBoard([
  { lane: 'a', model: 'a', answer: 'Canberra', num: null, yes: null },
  { lane: 'b', model: 'b', answer: 'canberra.', num: null, yes: null },
  { lane: 'c', model: 'c', answer: 'Sydney', num: null, yes: null },
], { lane: 'a', model: 'a', answer: 'Canberra', num: null, yes: null }).mode, 'consensus-2of3')

console.log('--- §5 (v4.0) no answer storage, by design -------------------------------')
// The verified-answer cache was removed by operator decision. Fresh
// generation on every turn; speed comes from hedged racing, not storage.
// Assert the DB contract: the answers table must not exist at all.
import { DatabaseSync } from 'node:sqlite'
const dbPath = process.env.GATEWAY_DB || '/home/z/my-project/db/custom.db'
const dbCheck = new DatabaseSync(dbPath)
const tables = (dbCheck.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as any[]).map((r) => r.name)
eq('no stored answers table exists', tables.includes('v3_verified_answers'), false)
dbCheck.close()

console.log('--- §6 learning loop ---')
// v4.0 RED-TEAM FIX (state pollution): the old test reused 'test-lane-A'
// against the PERSISTENT DB — every run's final laneLearn(false) sank the
// score the next run started from, so the suite oscillated PASS/FAIL across
// runs. A unique lane id per run makes the test deterministic.
const laneA = `test-lane-A-${Date.now().toString(36)}`
const laneB = `test-lane-B-${Date.now().toString(36)}`
laneLearn(laneA, 'math', true)
laneLearn(laneA, 'math', true)
eq('score rises on wins', laneScore(laneA, 'math') !== null && (laneScore(laneA, 'math') as number) > 70, true)
laneLearn(laneA, 'math', false)
eq('score sinks on loss', (laneScore(laneA, 'math') as number) < 75, true)
laneLearn(laneB, 'math', false)
eq('bad lane scores low', (laneScore(laneB, 'math') as number) <= 30, true)
const ranked = laneScoresAll().filter((s) => s.lane === laneA || s.lane === laneB).sort((a, b) => b.score - a.score)
eq('good lane outranks bad', ranked[0].lane, laneA)

console.log('--- §7 planner ---')
eq('arith turn plans XV', planV3([{ role: 'user', content: 'What is 17*23 + 456/8? Reply with ONLY the number.' }]).useXv, true)
eq('syllogism plans board', planV3([{ role: 'user', content: 'All roses are flowers. Some flowers fade quickly. Can we conclude that some roses fade quickly? Answer YES or NO, then one sentence why.' }]).useBoard, true)
const instr = planV3([{ role: 'user', content: 'Reply with EXACTLY this word: pineapple' }])
eq('instruction-only plans neither', instr.useXv || instr.useBoard, false)


console.log('--- §8 word-problem XV extraction (t60 fixes) ---')
near('percent-chain extract', xvExtract('A jacket costs $80. Discounted 15%, then 10% tax on the discounted price. Final price?')?.truth ?? NaN, 74.8, 1e-9)
near('pct-of extract', xvExtract('What is 15% of 240?')?.truth ?? NaN, 36, 1e-9)
eq('word-problem plans XV now', planV3([{ role: 'user', content: 'A jacket costs $80. Discounted 15%, then 10% tax on the discounted price. Final price in dollars?' }]).useXv, true)
eq('complex expr plans XV keywordless', planV3([{ role: 'user', content: 'What is 80*(1-0.15)*1.10? Reply with ONLY the number.' }]).useXv, true)
eq('range still not XV', planV3([{ role: 'user', content: 'What happened between 1990-2020 in tech?' }]).useXv, false)

console.log(`\nT57 VERDICT: ${pass} PASS / ${fail} FAIL`)
process.exit(fail > 0 ? 1 : 0)
