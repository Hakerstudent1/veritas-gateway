// diag-parallel.ts — what exactly happens when 20 fetches hit pollinations
// in parallel from inside this sandbox's Node runtime?
const URL_ = 'https://text.pollinations.ai/openai'
const body = JSON.stringify({ model: 'openai-fast', messages: [{ role: 'user', content: 'hi' }], max_tokens: 5 })

async function one(i: number) {
  const t0 = Date.now()
  try {
    const res = await fetch(URL_, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    })
    const txt = await res.text()
    return { i, status: res.status, ms: Date.now() - t0, head: txt.slice(0, 80) }
  } catch (e: any) {
    return { i, status: 0, ms: Date.now() - t0, head: `${e.name}: ${e.message} | cause: ${e.cause?.code || e.cause?.message || e.cause || 'none'}` }
  }
}

const out = await Promise.all(Array.from({ length: 20 }, (_, i) => one(i)))
for (const r of out.sort((a, b) => a.i - b.i)) {
  console.log(`#${r.i} status=${r.status} ${r.ms}ms ${r.head}`)
}
const bad = out.filter((r) => r.status !== 200)
console.log(`\n${out.length - bad.length}/20 ok; failure modes:`)
const modes = new Map<string, number>()
for (const b of bad) modes.set(b.head.split('|')[0], (modes.get(b.head.split('|')[0]) || 0) + 1)
for (const [m, c] of modes) console.log(' ', c, '×', m)
