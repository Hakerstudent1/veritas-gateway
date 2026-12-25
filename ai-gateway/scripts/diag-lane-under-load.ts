// diag-lane-under-load.ts — exactly what does the pollinations lane return
// when called THROUGH the engine at concurrency 6 (the gateway's setting)?
// Prints status + body head for every call, including bodies that look like
// errors. This mirrors server.ts's lane shape precisely.
const URL_ = 'https://text.pollinations.ai/openai'
const body = JSON.stringify({ model: 'openai-fast', messages: [{ role: 'user', content: 'hi' }], max_tokens: 5 })

let inFlight = 0
const log: string[] = []

async function laneCall(): Promise<{ status: number; raw: string; json: () => Promise<unknown> }> {
  inFlight++
  try {
    const res = await fetch(URL_, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    })
    const headersBlob = [...res.headers.entries()].map(([k, v]) => `${k}: ${v}`).join('\r\n')
    const text = await res.text()
    log.push(`status=${res.status} body=${text.slice(0, 140)}`)
    let parsed: unknown
    try { parsed = JSON.parse(text) } catch { parsed = { error: { message: text } } }
    return { status: res.status, raw: headersBlob, json: async () => parsed }
  } catch (e: any) {
    log.push(`EXCEPTION ${e.name}: ${e.message} cause=${e.cause?.code || e.cause || 'none'}`)
    throw e
  } finally {
    inFlight--
  }
}

// 20 requests, concurrency capped at 6 — same as the gateway
const pool = 6
const tasks = Array.from({ length: 20 }, () => laneCall())
const results: Array<{ status: number }> = []
for (let i = 0; i < tasks.length; i += pool) {
  const batch = tasks.slice(i, i + pool)
  const settled = await Promise.allSettled(batch)
  for (const s of settled) {
    if (s.status === 'fulfilled') results.push({ status: s.value.status })
    else results.push({ status: -1 })
  }
}
console.log(log.join('\n'))
const codes = new Map<number, number>()
for (const r of results) codes.set(r.status, (codes.get(r.status) || 0) + 1)
console.log('\ncode histogram:', JSON.stringify([...codes.entries()]))
