// Reproduce makeLaneCall's GET fallback exactly as coded, run it standalone
import { Agent, fetch as undiciFetch } from 'undici'
const agents = new Map()
function agentFor(host) {
  if (!agents.has(host)) agents.set(host, new Agent({ keepAliveTimeout: 120_000, pipelining: 1, connections: 2 }))
  return agents.get(host)
}
const headers = {
  'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
}
const host = 'text.pollinations.ai'
const body = { model: 'openai-fast', messages: [{ role: 'user', content: 'Reply with exactly: AGW_OK' }], max_tokens: 20 }
// POST first
const res = await undiciFetch('https://text.pollinations.ai/openai', {
  method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body), dispatcher: agentFor(host),
})
const text = await res.text()
console.log('POST status:', res.status, '| body head:', text.slice(0, 90))
// then GET fallback as coded
const prompt = encodeURIComponent(String(body.messages.at(-1).content))
const getUrl = `https://text.pollinations.ai/${prompt}?model=openai-fast`
console.log('GET url:', getUrl)
const getRes = await undiciFetch(getUrl, { headers: { 'User-Agent': headers['User-Agent'], Accept: headers.Accept }, dispatcher: agentFor(host) })
const plain = await getRes.text()
console.log('GET status:', getRes.status, '| body head:', plain.slice(0, 90))
