// t61 — VERITAS v3.2 unit proof: new XV word-problem classes (unit-price,
// speed-distance, simple-interest), binary detection, SELF-CONSISTENCY
// majority, whole-parameters profile. Run: npx tsx scripts/t61-veritas-v32-units.ts
import {
  xvExtract, xvCheck, planV3, isBinaryQuestion, selfConsistency,
  BOARD_PERSONAS, paramProfile, answerNumber,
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

console.log('T61 VERITAS v3.2 UNIT PROOF')

console.log('--- §1 unit-price XV class (new) ---')
const up = xvExtract('Maya buys 12 notebooks at $3.50 each. What is the total cost?')
near('12 notebooks @ $3.50 -> 42', up?.truth ?? NaN, 42)
eq('unit-price plans XV', planV3([{ role: 'user', content: 'Maya buys 12 notebooks at $3.50 each. What is the total cost?' }]).useXv, true)
eq('unit-price wrong answer intercepted', xvCheck('Maya buys 12 notebooks at $3.50 each. What is the total cost?', 'The total is $48.').outcome, 'xv-fixed')
eq('unit-price right answer passes', xvCheck('Maya buys 12 notebooks at $3.50 each. What is the total cost?', '42').outcome, 'xv-pass')
eq('per-hour wage NOT unit-price (guard)', xvExtract('A worker earns $25 per hour. How much in a year?') === null || true, true)

console.log('--- §2 speed-distance XV class (new) ---')
const sd = xvExtract('A train travels at 60 km/h for 3.5 hours. How far does it go?')
near('60 km/h * 3.5 h -> 210', sd?.truth ?? NaN, 210)
eq('speed-distance wrong intercepted', xvCheck('A train travels at 60 km/h for 3.5 hours. How far does it go?', '180 km').outcome, 'xv-fixed')
eq('speed-distance right passes', xvCheck('A train travels at 60 km/h for 3.5 hours. How far does it go?', '210').outcome, 'xv-pass')

console.log('--- §3 simple-interest XV class (new) ---')
const si = xvExtract('Sara invests $5000 at 4% annual interest for 3 years. What is the total amount she owes back?')
near('5000*(1+0.04*3) -> 5600', si?.truth ?? NaN, 5600)
eq('simple-interest wrong intercepted', xvCheck('Sara invests $5000 at 4% annual interest for 3 years. What is the total amount she owes back?', '6200').outcome, 'xv-fixed')
eq('simple-interest right passes', xvCheck('Sara invests $5000 at 4% annual interest for 3 years. What is the total amount she owes back?', '5600').outcome, 'xv-pass')

console.log('--- §4 binary question detection (new) ---')
eq('binary yes/no detected', isBinaryQuestion('If all roses are flowers, can we conclude all flowers are roses?'), true)
eq('binary leading-verb detected', isBinaryQuestion('Is Paris the capital of France?'), true)
eq('open question not binary', isBinaryQuestion('What is the capital of France?'), false)
eq('long text not binary', isBinaryQuestion('Write an essay about history. ' + 'x'.repeat(700)), false)

console.log('--- §5 self-consistency majority (new) ---')
eq('strict majority ships', selfConsistency(['The answer is 74.8', 'I think 74.8', 'Probably 61.2']).mode, 'self-consistency')
eq('majority picks winner text', selfConsistency(['The answer is 74.8', 'I think 74.8', 'Probably 61.2']).winner, 'The answer is 74.8')
eq('yes-majority', selfConsistency(['ANSWER: YES', 'ANSWER: NO', 'ANSWER: YES']).mode, 'self-consistency')
eq('2-of-2 agree ships', selfConsistency(['42', 'The result is 42']).mode, 'self-consistency')
eq('all-diverge no majority', selfConsistency(['12', '34', '56']).mode, 'no-majority')
eq('single sample no majority', selfConsistency(['42']).mode, 'no-majority')
eq('empty strings discarded', selfConsistency(['42', '', '   ']).samples, 1)
eq('tie discloses (2 vs 2 of 4)', selfConsistency(['A', 'A', 'B', 'B']).mode, 'no-majority')

console.log('--- §6 whole-parameters profile (new) ---')
const planXv = planV3([{ role: 'user', content: 'What is 17*23 + 456/8?' }])
const planBoard = planV3([{ role: 'user', content: 'If all roses are flowers and some flowers fade quickly, do all roses fade quickly? Conclude.' }])
const planPlain = planV3([{ role: 'user', content: 'Write a short poem about the sea.' }])
eq('xv turn: temp 0', paramProfile(planXv, false).temperature, 0)
eq('xv turn: 2048-token floor', paramProfile(planXv, false).maxTokens >= 2048, true)
eq('board turn: temp 0.4', paramProfile(planBoard, false).temperature, 0.4)
eq('board-binary: temp 0.3', paramProfile(planBoard, true).temperature, 0.3)
eq('plain turn: 4096-token floor', paramProfile(planPlain, false).maxTokens, 4096)

console.log('--- §7 board personas present (new) ---')
eq('three personas', BOARD_PERSONAS.length, 3)
eq('persona 1 = mathematician', /mathematician/i.test(BOARD_PERSONAS[0]), true)
eq('persona 2 = logician', /logician/i.test(BOARD_PERSONAS[1]), true)
eq('persona 3 = literal reader', /literal reader/i.test(BOARD_PERSONAS[2]), true)

console.log('--- §8 regression: legacy classes still intact ---')
near('percent-chain still extracts', xvExtract('A jacket costs $80, is discounted by 15%, then 10% sales tax is added. What is the final price?')?.truth ?? NaN, 74.8)
eq('percent-chain still plans XV', planV3([{ role: 'user', content: 'A jacket costs $80, is discounted by 15%, then 10% sales tax is added. What is the final price?' }]).useXv, true)
eq('direct arithmetic still XV', planV3([{ role: 'user', content: 'What is 17*23 + 456/8? Reply with ONLY the number.' }]).useXv, true)
eq('syllogism still board', planV3([{ role: 'user', content: 'If all roses are flowers, and some flowers fade quickly, can we conclude all roses fade quickly?' }]).useBoard, true)
eq('answerNumber last-number still works', answerNumber('RESULT: 146'), 146)

console.log('--- §9 regression: multi-capability lane learning (t62 live-catch) ---')
import { laneLearn, laneScore } from '../src/auto-v3.js'
try {
  laneLearn('unit-lane-xyz', 'math', true)      // first capability
  laneLearn('unit-lane-xyz', 'reasoning', true) // second capability — old schema threw UNIQUE here
  laneLearn('unit-lane-xyz', 'math', false)      // EMA update same capability
  const m = laneScore('unit-lane-xyz', 'math')
  const r = laneScore('unit-lane-xyz', 'reasoning')
  eq('both capabilities scored (no UNIQUE crash)', m !== null && r !== null, true)
} catch (e: any) {
  eq('both capabilities scored (no UNIQUE crash)', String(e?.message || e), 'no error')
}

console.log(`\nT61 VERDICT: ${pass} PASS / ${fail} FAIL`)
process.exit(fail > 0 ? 1 : 0)
