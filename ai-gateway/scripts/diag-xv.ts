// diag-xv.ts — check xvExtract/planV3 on the t60 polluted cases
import { xvExtract, planV3 } from '../src/auto-v3.js'
const q = 'A bat and a ball cost $1.10 total. The bat costs $1.00 more than the ball. Ball\'s cost in dollars? Reply with ONLY the number. [t1]'
console.log('xvExtract batball:', JSON.stringify(xvExtract(q)))
console.log('plan batball:', JSON.stringify(planV3([{ role: 'user', content: q }])))
const q2 = 'All roses are flowers. Some flowers fade quickly. Conclude: some roses fade quickly? Answer YES or NO, then one sentence. [t2]'
console.log('plan syllogism:', JSON.stringify(planV3([{ role: 'user', content: q2 }])))
const q3 = 'What is 80*(1-0.15)*1.10? Reply with ONLY the number. [t3]'
console.log('xvExtract complex:', JSON.stringify(xvExtract(q3)))
