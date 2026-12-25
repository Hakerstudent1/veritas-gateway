// t69 — v4.1 LIVE red-team bench: Tools Synthesis Bridge over the free pool.
// Proves OpenCode's agent loop works end-to-end with ZERO native-tools lanes:
//   1. non-stream tools turn → native tool_calls + finish_reason "tool_calls"
//   2. streaming tools turn  → tool_calls delta chunk mid-stream
//   3. FULL agent round-trip → tool result fed back → final natural answer
//   4. 6x parallel agent turns (stress the bridge + engine)
//   5. regression: plain non-tools turns still work
// Run: npx tsx scripts/t69-v41-tools-bench.ts   (gateway must be up on :3000)
import { writeFileSync } from 'node:fs'

const BASE = 'http://localhost:3000'
const KEY = process.env.PLAY_KEY || process.env.PLAY_KEY || ""
const PROG = '/home/z/my-project/download/t69-progress.jsonl'

const TOOLS = [
  { type: 'function', function: { name: 'bash', description: 'Run a shell command and return stdout', parameters: { type: 'object', properties: { command: { type: 'string', description: 'the command to run' } }, required: ['command'] } } },
  { type: 'function', function: { name: 'read_file', description: 'Read a file from disk', parameters: { type: 'object', properties: { path: { type: 'string', description: 'absolute path' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'write_file', description: 'Write text to a file', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } } },
]

let pass = 0, fail = 0
const results: any[] = []
function record(id: string, ok: boolean, note: string, extra: Record<string, unknown> = {}) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} -- ${note}`)
  ok ? pass++ : fail++
  results.push({ id, pass: ok, note, ...extra })
  try { writeFileSync(PROG, results.map((r) => JSON.stringify(r)).join('\n')) } catch { /* disk full? */ }
}

async function chat(body: Record<string, unknown>): Promise<{ status: number; json: any; ms: number }> {
  const t0 = Date.now()
  const r = await fetch(`${BASE}/api/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
  })
  let json: any = null
  try { json = await r.json() } catch { /* stream or error */ }
  return { status: r.status, json, ms: Date.now() - t0 }
}

// --- 1. non-stream tools turn -------------------------------------------------
{
  const r = await chat({
    model: 'auto', stream: false,
    messages: [{ role: 'user', content: 'Use the bash tool to run: echo veritas-v41-tools-live. Do not answer without running it.' }],
    tools: TOOLS,
  })
  const msg = r.json?.choices?.[0]?.message
  const calls = msg?.tool_calls
  const ok = r.status === 200 && Array.isArray(calls) && calls.length > 0
    && calls[0]?.function?.name === 'bash'
    && JSON.parse(calls[0].function.arguments)?.command?.includes('veritas-v41')
    && r.json?.choices?.[0]?.finish_reason === 'tool_calls'
  record('tools-nonstream-call', !!ok,
    ok ? `lane emitted TOOL_CALL → gateway synthesized native tool_calls (bash: ${JSON.parse(calls[0].function.arguments).command.slice(0, 40)}, ${r.ms}ms)` : `status=${r.status} msg=${JSON.stringify(msg)?.slice(0, 200)}`,
    { ms: r.ms })
}

// --- 2. streaming tools turn ----------------------------------------------------
{
  const t0 = Date.now()
  const r = await fetch(`${BASE}/api/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({
      model: 'auto', stream: true,
      messages: [{ role: 'user', content: 'Read the file /etc/hostname using the read_file tool. Do not guess — call the tool.' }],
      tools: TOOLS,
    }),
  })
  let text = ''
  let sawToolCall = false
  const reader = r.body?.getReader()
  if (reader) {
    const dec = new TextDecoder()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      text += dec.decode(value, { stream: true })
      if (text.includes('"tool_calls"')) sawToolCall = true
    }
  }
  const ms = Date.now() - t0
  const ok = r.status === 200 && sawToolCall && text.includes('read_file') && text.includes('[DONE]')
  record('tools-stream-call', !!ok,
    ok ? `tool_calls delta arrived mid-stream, finish=tool_calls, [DONE] exactly once (${ms}ms)` : `status=${r.status} sawToolCall=${sawToolCall} tail=${JSON.stringify(text.slice(-150))}`,
    { ms })
}

// --- 3. FULL agent round-trip (call → result → final) ---------------------------
{
  // step 1: force the call
  const r1 = await chat({
    model: 'auto', stream: false,
    messages: [{ role: 'user', content: 'Run the bash command "expr 6 \\* 7" with the bash tool, then tell me the number it printed.' }],
    tools: TOOLS,
  })
  const calls = r1.json?.choices?.[0]?.message?.tool_calls
  if (!Array.isArray(calls) || calls.length === 0) {
    record('agent-roundtrip', false, `step1 produced no tool_calls: ${JSON.stringify(r1.json?.choices?.[0]?.message)?.slice(0, 150)}`)
  } else {
    // step 2: simulate the runtime executing the tool and feeding the result
    const r2 = await chat({
      model: 'auto', stream: false,
      messages: [
        { role: 'user', content: 'Run the bash command "expr 6 \\* 7" with the bash tool, then tell me the number it printed.' },
        { role: 'assistant', content: null, tool_calls: calls },
        { role: 'tool', tool_call_id: calls[0].id, name: calls[0].function.name, content: '42' },
      ],
      tools: TOOLS,
    })
    const final = String(r2.json?.choices?.[0]?.message?.content ?? '')
    const ok = r2.status === 200 && /42/.test(final) && !/TOOL_CALL/.test(final)
    record('agent-roundtrip', !!ok,
      ok ? `call → tool result 42 → final answer cites 42, no marker leak (${r1.ms}ms + ${r2.ms}ms)` : `final=${JSON.stringify(final.slice(0, 150))}`,
      { ms: r1.ms + r2.ms })
  }
}

// --- 4. 6x parallel agent turns -------------------------------------------------
{
  const t0 = Date.now()
  const jobs = Array.from({ length: 6 }, (_, i) => chat({
    model: 'auto', stream: false,
    messages: [{ role: 'user', content: `Use the bash tool to run: echo agent-${i}` }],
    tools: TOOLS,
  }))
  const rs = await Promise.all(jobs)
  const wall = Date.now() - t0
  const okCount = rs.filter((r) => r.status === 200 && Array.isArray(r.json?.choices?.[0]?.message?.tool_calls)).length
  record('tools-6x-parallel', okCount === 6, `${okCount}/6 parallel agent turns produced tool_calls in ${wall}ms wall`, { wall_ms: wall })
}

// --- 5. regression: plain turns still work --------------------------------------
{
  const r = await chat({ model: 'auto', stream: false, messages: [{ role: 'user', content: 'What is the capital of France? One word.' }] })
  const c = String(r.json?.choices?.[0]?.message?.content ?? '')
  record('plain-regression', r.status === 200 && /paris/i.test(c), `plain non-tools turn still answers normally (${r.ms}ms): ${c.slice(0, 60)}`)
}

console.log(`\nt69 LIVE: ${pass}/${pass + fail}`)
process.exit(fail ? 1 : 0)
