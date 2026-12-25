const BASE = 'http://127.0.0.1:3100'
const KEY = process.env.PLAY_KEY || ""
const NONCE = Date.now().toString(36)
async function gw(q: string) {
  const t0 = Date.now()
  const r = await fetch(`${BASE}/api/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model: 'auto', stream: false, messages: [{ role: 'user', content: q }] }),
  })
  const j = await r.json().catch(() => null)
  return { status: r.status, content: String(j?.choices?.[0]?.message?.content ?? ''), ms: Date.now() - t0, xv: j?.choices?.[0]?.message?.content ? '' : '' , hdr: Object.fromEntries(r.headers as any) }
}
const lastNum = (s: string) => { const m = s.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/g); return m ? Number(m[m.length - 1]) : null }

const bb = await gw(`A bat and a ball cost 1100 rs in total. The bat costs 1000 rs more than the ball. How many rs does the BALL cost? (${NONCE}bb)`)
console.log(`bat-ball: got=${lastNum(bb.content)} want=50 status=${bb.status} ${bb.ms}ms  hdr-x-veritas="${(bb.hdr as any)['x-veritas'] || ''}"`)
console.log(`  answer: ${bb.content.slice(0, 140)}`)

const sy = await gw(`All roses are flowers. Some flowers fade quickly. Can we conclude with CERTAINTY that some roses fade quickly? Answer YES or NO only. (${NONCE}sy)`)
console.log(`syllogism: answer="${sy.content.slice(0, 60)}" status=${sy.status} ${sy.ms}ms hdr="${(sy.hdr as any)['x-veritas'] || ''}"`)

// storm-park speed probe: a few h2h-style math questions, measure wall
for (const q of [`What is 19*3+6? Number only. (${NONCE}q1)`, `What is 15% of 480? Number only. (${NONCE}q2)`, `A cycle costs 3000 rs with a 25% discount. Final price in rs? Number only. (${NONCE}q3)`]) {
  const r = await gw(q)
  console.log(`h2h-sample: got=${lastNum(r.content)} ${r.ms}ms status=${r.status}`)
}
