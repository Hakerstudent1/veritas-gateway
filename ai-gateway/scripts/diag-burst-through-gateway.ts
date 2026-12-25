// diag-burst-through-gateway.ts — 12 quick requests through the live
// gateway, printing per-request status + latency, to see which stage stalls.
const KEY = (await import('node:fs')).readFileSync('/home/z/my-project/audit-key.txt', 'utf8').trim()
const base = 'http://127.0.0.1:3000/api/v1/chat/completions'

async function one(i: number) {
  const t0 = Date.now()
  try {
    const res = await fetch(base, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'gpt-6.3-astra', messages: [{ role: 'user', content: `Reply ${i}` }], max_tokens: 10 }),
    })
    const txt = await res.text()
    return { i, status: res.status, ms: Date.now() - t0, head: txt.slice(0, 60) }
  } catch (e: any) {
    return { i, status: 0, ms: Date.now() - t0, head: `${e.name}: ${e.message}` }
  }
}

const out = await Promise.all(Array.from({ length: 12 }, (_, i) => one(i)))
for (const r of out.sort((a, b) => a.i - b.i)) console.log(`#${r.i} ${r.status} ${r.ms}ms ${r.head}`)
const ok = out.filter((r) => r.status === 200).length
console.log(`\n${ok}/12 ok`)
