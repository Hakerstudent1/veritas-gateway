// ===========================================================================
// test-auth-flow.ts — E2E proof of the new gateway surface:
//   1. signup → session token + first API key
//   2. duplicate signup rejected, weak password rejected
//   3. login (right + wrong password)
//   4. /auth/me with session; API key list; create + revoke keys
//   5. revoked key no longer authenticates; new key does
//   6. user key calls /api/v1/models + /api/v1/chat/completions (200)
//   7. play key still works (operator path)
//   8. dashboard HTML served at GET / (and contains login/signup markers)
//   9. paste-a-key lane: a fake groq-format key registers a lane (unit-level,
//      live probe skipped — we don't own a real groq key)
// ===========================================================================
const BASE = 'http://127.0.0.1:3000'

let pass = 0, fail = 0
function check(name: string, ok: boolean, note = '') {
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (note ? '  -- ' + note : ''))
  ok ? pass++ : fail++
}

async function j(path: string, method: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let data: any = {}
  try { data = JSON.parse(text) } catch { data = { _raw: text } }
  return { status: res.status, data, raw: text }
}

const u = `tester${Date.now() % 100000}`

// 1. signup
let r = await j('/auth/signup', 'POST', { username: u, password: 'correct-horse-battery' })
check('signup returns session + first API key', r.status === 200 && !!r.data.token && !!r.data.apiKey?.startsWith('sk-agw-'),
  `user=${u} key=${r.data.apiKey?.slice(0, 12)}…`)
const session = r.data.token
const key1: string = r.data.apiKey

// 2. dup + weak
r = await j('/auth/signup', 'POST', { username: u, password: 'correct-horse-battery' })
check('duplicate username rejected', r.status === 400)
r = await j('/auth/signup', 'POST', { username: 'x' + u, password: 'short' })
check('weak password rejected', r.status === 400)

// 3. login
r = await j('/auth/login', 'POST', { username: u, password: 'correct-horse-battery' })
check('login works', r.status === 200 && !!r.data.token)
r = await j('/auth/login', 'POST', { username: u, password: 'wrong-password-123' })
check('wrong password rejected', r.status === 401)

// 4. session + keys
r = await j('/auth/me', 'GET', undefined, { 'x-session': session })
check('/auth/me with session', r.status === 200 && r.data.username === u)
r = await j('/auth/keys', 'GET', undefined, { 'x-session': session })
check('key list has the signup key', r.status === 200 && r.data.keys.length >= 1)
r = await j('/auth/keys', 'POST', {}, { 'x-session': session })
const key2: string = r.data.key
check('create second key', r.status === 200 && key2.startsWith('sk-agw-'))

// 5. revoke key2, verify auth
r = await j('/auth/keys', 'GET', undefined, { 'x-session': session })
const kid = r.data.keys.find((k: any) => k.key_prefix === key2.slice(0, 12))?.id
await j('/auth/keys/revoke', 'POST', { id: kid }, { 'x-session': session })
r = await j('/api/v1/models', 'GET', undefined, { Authorization: `Bearer ${key2}` })
check('revoked key rejected (401)', r.status === 401)
r = await j('/api/v1/models', 'GET', undefined, { Authorization: `Bearer ${key1}` })
check('valid user key authenticates /api/v1/models', r.status === 200 && r.data.data?.length >= 5, `${r.data.data?.length} models`)

// 6. real completion with a user key (tiny prompt; upstream is the free lane)
r = await j('/api/v1/chat/completions', 'POST', {
  model: 'gpt-6.3-astra', messages: [{ role: 'user', content: 'Reply OK' }], max_tokens: 10,
}, { Authorization: `Bearer ${key1}` })
check('user key completes a chat (200)', r.status === 200 && !!r.data.choices?.[0]?.message?.content,
  `status=${r.status} ${r.status !== 200 ? r.raw.slice(0, 80) : 'content ok'}`)

// 7. play key
const PLAY = process.env.PLAY_KEY || require('node:fs').readFileSync('/home/z/my-project/audit-key.txt', 'utf8').trim()
r = await j('/api/v1/models', 'GET', undefined, { Authorization: `Bearer ${PLAY}` })
check('operator play key still works', r.status === 200)

// 8. dashboard
r = await j('/', 'GET')
check('dashboard served with login/signup', r.status === 200 && r.raw.includes('Log in') && r.raw.includes('Sign up')
  && r.raw.includes('viewport'))

// 9. lane add: live-probe rejects a fake groq-format key (no working key, no lane)
const fakeGroq = 'gsk_' + 'A'.repeat(40)
r = await j('/admin/lanes', 'POST', { key: fakeGroq, label: 'fake-groq' })
check('fake key rejected by live probe (no poisoned lane)', r.status === 400 && /rejected by groq/i.test(r.data.error || ''),
  (r.data.error || '').slice(0, 80))
r = await j('/admin/lanes', 'POST', { key: 'not-a-key-format' })
check('garbage key rejected', r.status === 400)

// 10. health shows only the anon lane (fake key did NOT become a lane)
r = await j('/health', 'GET')
check('health lists only real lanes', r.data.engine?.lanes?.length === 1,
  r.data.engine?.lanes?.map((l: any) => l.name).join(', '))

console.log(`\nAUTH/LANE E2E: ${pass} pass, ${fail} fail`)
process.exit(fail === 0 ? 0 : 1)
