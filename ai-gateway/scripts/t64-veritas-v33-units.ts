// t64 — VERITAS v3.3 unit proof: 7 new XV classes, semantic cache
// normalization, facts-turn detection, code-block extraction.
// Run: npx tsx scripts/t64-veritas-v33-units.ts
import {
  xvExtract, xvCheck, planV3, isFactsTurn, extractCodeBlock,
} from '../src/auto-v3.js'

let pass = 0, fail = 0
const eq = (name: string, got: unknown, want: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(want)
  if (ok) pass++; else fail++
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` — got ${JSON.stringify(got)} want ${JSON.stringify(want)}`}`)
}
const near = (name: string, got: number | null | undefined, want: number, tol = 1e-9) => {
  const ok = got !== null && got !== undefined && Math.abs(got - want) <= tol
  if (ok) pass++; else fail++
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` — got ${got} want ${want}`}`)
}

console.log('T64 VERITAS v3.3 UNIT PROOF')

console.log('--- §1 reverse percent (the 96->80 trap) ---')
near('96 is 120% of what number -> 80', xvExtract('96 is 120% of what number?')?.truth, 80)
eq('reverse-pct wrong answer intercepted', xvCheck('96 is 120% of what number?', '115.2').outcome, 'xv-fixed')
eq('reverse-pct right answer passes', xvCheck('96 is 120% of what number?', '80').outcome, 'xv-pass')

console.log('--- §2 percent change ---')
near('from 80 to 100 pct increase -> 25', xvExtract('Going from 80 to 100, what is the percent increase?')?.truth, 25)
near('what pct decrease from 200 to 150 -> -25', xvExtract('What is the percent decrease from 200 to 150?')?.truth, -25)
eq('pct-change wrong intercepted', xvCheck('What is the percent increase from 80 to 100?', '20').outcome, 'xv-fixed')
eq('direction-mismatch skipped (increase w/ to<from)', xvExtract('What is the percent increase from 100 to 80?'), null)

console.log('--- §3 average ---')
near('average of 12, 15, 18, 21 -> 16.5', xvExtract('What is the average of 12, 15, 18 and 21?')?.truth, 16.5)
eq('average wrong intercepted', xvCheck('What is the average of 12, 15, 18 and 21?', '18').outcome, 'xv-fixed')

console.log('--- §4 work rate ---')
near('A 6h B 3h together -> 2', xvExtract('A alone takes 6 hours and B alone takes 3 hours to paint a room. Working together, how long?', )?.truth, 2)

console.log('--- §5 time conversion ---')
near('minutes in 2.5 hours -> 150', xvExtract('How many minutes are in 2.5 hours?')?.truth, 150)
near('hours in 180 minutes -> 3', xvExtract('How many hours are in 180 minutes?')?.truth, 3)

console.log('--- §6 linear sum/difference ---')
near('sum 25 diff 7 larger -> 16', xvExtract('Two numbers have a sum of 25 and a difference of 7. What is the larger number?')?.truth, 16)

console.log('--- §7 facts turn detection ---')
eq('latest detected', isFactsTurn('What is the latest version of Node.js?'), true)
eq('2026+who detected', isFactsTurn('Who won the 2026 world cup?'), true)
eq('timeless math NOT facts', isFactsTurn('What is 17*23+456/8?'), false)
eq('plain chat NOT facts', isFactsTurn('Write a poem about the sea.'), false)

console.log('--- §8 code block extraction ---')
const pyBlock = extractCodeBlock('Here you go:\n```python\ndef add(a, b):\n    return a + b\n```\nDone!')
eq('python fence lang', pyBlock?.lang, 'python')
eq('python fence code', pyBlock?.code.includes('def add'), true)
const jsBlock = extractCodeBlock('```js\nconst x = 1;\nconsole.log(x);\n```')
eq('js fence detected', jsBlock?.lang, 'js')
eq('no code -> null', extractCodeBlock('The answer is 42, no code here.'), null)

console.log('--- §9 semantic cache normalization ---')
// same computation, different phrasing -> same hash (tested via xvExtract equality + the norm rules)
const a = xvExtract('What is 17*23 + 456/8?')
const b = xvExtract('17*23+456/8 — what does this equal?')
near('phrasing variant same truth', a?.truth, b?.truth ?? NaN)
eq('parens preserved: (2+3)*4 != 2+3*4', xvExtract('(2+3)*4')?.truth !== xvExtract('2+3*4')?.truth, true)

console.log('--- §10 regression: all legacy classes intact ---')
near('percent-tax chain: 80*(1-0.15)*(1+0.08) -> 74.8', xvExtract('A jacket costs $80 and is discounted 15%, then 10% sales tax is added. What is the final price?')?.truth, 74.8, 1e-6)
near('unit-price still 42', xvExtract('Maya buys 12 notebooks at $3.50 each. What is the total cost?')?.truth, 42)
near('speed-distance still 210', xvExtract('A train travels at 60 km/h for 3.5 hours. How far does it go?')?.truth, 210)
near('simple interest still 5600', xvExtract('$5000 is invested at 4% annual interest for 3 years. What is the total amount?')?.truth, 5600)
near('direct arithmetic still 448', xvExtract('What is 17*23 + 456/8?')?.truth, 448)

const T64 = pass + fail
console.log(`\nT64 VERDICT: ${pass} PASS / ${fail} FAIL`)
process.exit(fail > 0 ? 1 : 0)
