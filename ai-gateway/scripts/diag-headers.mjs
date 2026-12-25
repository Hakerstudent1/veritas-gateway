import { fetch as undiciFetch } from 'undici'
const url = 'https://text.pollinations.ai/hello?model=openai-fast'
const variants = [
  ['bare', {}],
  ['UA only', { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' }],
  ['UA+Accept', { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', Accept: 'application/json, text/plain, */*' }],
  ['Accept only', { Accept: 'application/json, text/plain, */*' }],
]
for (const [name, headers] of variants) {
  try {
    const r = await undiciFetch(url, { headers })
    const t = await r.text()
    console.log(name.padEnd(10), '→', r.status, '|', t.slice(0, 60))
  } catch (e) { console.log(name.padEnd(10), '→ THROW', String(e).slice(0, 80)) }
}
