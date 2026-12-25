import { Agent, fetch as undiciFetch } from 'undici'
const body = { model: 'openai-fast', messages: [{ role: 'user', content: 'hi' }] }
const headers = { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', Accept: 'application/json, text/plain, */*' }
const agent = new Agent({ keepAliveTimeout: 120_000, pipelining: 1, connections: 2 })
console.log('— 4 requests through ONE keep-alive agent —')
for (let i = 1; i <= 4; i++) {
  const r = await undiciFetch('https://text.pollinations.ai/openai', { method: 'POST', headers, body: JSON.stringify(body), dispatcher: agent })
  const t = await r.text()
  console.log(`agent req${i}: ${r.status} ${t.slice(0, 70)}`)
}
console.log('— 4 requests with NO agent (fresh connection each) —')
for (let i = 1; i <= 4; i++) {
  const r = await undiciFetch('https://text.pollinations.ai/openai', { method: 'POST', headers, body: JSON.stringify(body) })
  const t = await r.text()
  console.log(`bare req${i}: ${r.status} ${t.slice(0, 70)}`)
}
agent.destroy()
