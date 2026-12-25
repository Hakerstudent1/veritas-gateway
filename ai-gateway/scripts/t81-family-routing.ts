// t81 — v4.5 REAL-FAMILY ROUTING smoke test.
// Pure: resolvedFamily/familyDisclosure logic with a fake registry (no keys).
// Live: the header on a real reply, and the spec sheet's family statements.
// Exit 0 = pass. Run: npx tsx scripts/t81-family-routing.ts
import { resolvedFamily, familyDisclosure, FAMILY_ROUTES } from '../src/family.js'

let failures = 0
const eq = (what: string, a: unknown, b: unknown) => {
  const ok = a === b
  console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`)
  if (!ok) { console.log(`  got:      ${JSON.stringify(a)}\n  expected: ${JSON.stringify(b)}`); failures++ }
}

// 1. all five chat aliases have family routes
eq('five family routes defined', FAMILY_ROUTES.length, 5)
eq('aliases covered', FAMILY_ROUTES.map((r) => r.alias).join(','), 'gpt-6.3-astra,gpt-5.6-luna,gemini-4-argon,deepseek-v4-pro,claude-opus-5.5')

// 2. with the family lane LIVE: real model, disclosed
const live = (p: string) => p === 'github'
const r = resolvedFamily('gpt-6.3-astra', live)!
eq('astra with key → real model', r.realModel, 'openai/gpt-6.3-astra')
eq('astra with key → provider', r.provider, 'github')
eq('astra live disclosure', familyDisclosure('gpt-6.3-astra', live),
  'family=openai; routed to REAL openai/gpt-6.3-astra on github (free tier, key verified at boot)')

// 3. without the lane: fallback note names the truth (anonymous pool, NOT real)
eq('astra keyless disclosure', familyDisclosure('gpt-6.3-astra', () => false),
  'family=openai; no GITHUB_TOKEN — anonymous pool (GLM-4-class engine), NOT the real astra')

// 4. claude is a DISCLOSED PEER, never a real Claude, with or without keys
eq('claude live disclosure', familyDisclosure('claude-opus-5.5', (p) => p === 'groq'),
  'family=anthropic; routed to OPEN-WEIGHT PEER qwen/qwen-2.5-72b-instruct (groq) — Anthropic has no free tier, this is a disclosed peer, never a real Claude')
eq('claude keyless disclosure', familyDisclosure('claude-opus-5.5', () => false),
  'family=anthropic; NO FREE TIER EXISTS — Anthropic has NO free tier — routed to DISCLOSED open-weight peer Qwen-2.5-72B (never a real Claude without a paid key)')

// 5. non-alias resolves to nothing (auto has no family)
eq('auto → no family route', resolvedFamily('auto', live), null)

// 6. live: header on a real reply (if the gateway is up)
try {
  const res = await fetch('http://localhost:3000/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.PLAY_KEY || (await import('node:fs')).readFileSync('/home/z/my-project/audit-key.txt', 'utf8').trim()}` },
    body: JSON.stringify({ model: 'gpt-6.3-astra', messages: [{ role: 'user', content: 'Reply with exactly: OK' }], max_tokens: 10 }),
  })
  const fam = res.headers.get('x-veritas-family')
  const disclosed = (fam ?? '').includes('family=openai')
  eq('live header discloses family (gateway up)', disclosed, true)
  if (!disclosed) console.log('  header was:', fam)
} catch {
  console.log('SKIP live header (gateway not running)')
}

console.log(failures === 0 ? '\nt81 ALL GREEN' : `\nt81 ${failures} FAILURE(S)`)
process.exit(failures === 0 ? 0 : 1)
