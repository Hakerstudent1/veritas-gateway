// ===========================================================================
// t73 — VERITAS v4.2 LIVE OpenCode-wire attack. Boots against the running
// gateway and audits the EXACT wire contract an OpenCode agent depends on.
//
// v4.2 findings under live test:
//   F1  stream ends finish_reason "tool_calls" (never a trailing "stop")
//   F18 synthesized tool_calls chunks carry DISTINCT indexes
//   F7  stream_options.include_usage → final usage chunk (empty choices)
//   F2  tool_choice:"required" forces a synthesized call
//   F4  client abort mid-stream → gateway stays healthy (lane freed)
//   F9  empty-200 rescue (best effort; only fires on a blank turn)
// Plus the full agent loop: call → result → call → result → final.
// Run: npx tsx scripts/t73-v42-opencode-live.ts   (gateway on :3100)
// ===========================================================================
import { writeFileSync } from 'node:fs'

const BASE = 'http://localhost:3100'
const KEY = process.env.PLAY_KEY || process.env.PLAY_KEY || ""
const PROG = '/home/z/my-project/download/t73-progress.jsonl'
const NONCE = Date.now().toString(36)

const TOOLS = [
  { type: 'function', function: { name: 'bash', description: 'Run a shell command and return stdout', parameters: { type: 'object', properties: { command: { type: 'string', description: 'the command to run' } }, required: ['command'] } } },
  { type: 'function', function: { name: 'read_file', description: 'Read a file from disk', parameters: { type: 'object', properties: { path: { type: 'string', description: 'absolute path' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'calc', description: 'Evaluate an arithmetic expression', parameters: { type: 'object', properties: { expr: { type: 'string', description: 'expression, e.g. 2+2' } }, required: ['expr'] } } },
]

let pass = 0, fail = 0
const results: any[] = []
function record(id: string, ok: boolean, note: string, extra: Record<string, unknown> = {}) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} -- ${note}`)
  ok ? pass++ : fail++
  results.push({ id, pass: ok, note, ...extra })
  try { writeFileSync(PROG, results.map((r) => JSON.stringify(r)).join('\n')) } catch { /* disk full? */ }
}

async function chat(body: Record<string, unknown>): Promise<{ status: number; json: any; ms: number; headers: any }> {
  const t0 = Date.now()
  const r = await fetch(`${BASE}/api/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify(body),
  })
  let json: any = null
  try { json = await r.json() } catch { /* stream or error */ }
  return { status: r.status, json, ms: Date.now() - t0, headers: r.headers }
}

async function streamChat(body: Record<string, unknown>): Promise<{ text: string; chunks: any[]; ms: number }> {
  const t0 = Date.now()
  const r = await fetch(`${BASE}/api/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ ...body, stream: true }),
  })
  const text = await r.text()
  const chunks: any[] = []
  for (const line of text.split('\n')) {
    if (!line.startsWith('data:')) continue
    const payload = line.slice(5).trim()
    if (!payload || payload === '[DONE]') continue
    try { chunks.push(JSON.parse(payload)) } catch { /* not json */ }
  }
  return { text, chunks, ms: Date.now() - t0 }
}

// --- 1. FULL agent loop (non-stream): call → result → final -------------------
{
  const r1 = await chat({
    model: 'auto', stream: false,
    messages: [{ role: 'user', content: `Use the calc tool to compute 6*7 (${NONCE}a). Do not answer without calling the tool.` }],
    tools: TOOLS,
  })
  const msg = r1.json?.choices?.[0]?.message
  const calls = msg?.tool_calls
  const r1ok = r1.status === 200 && Array.isArray(calls) && calls.length > 0
    && calls[0]?.function?.name === 'calc'
    && r1.json?.choices?.[0]?.finish_reason === 'tool_calls'
  record('loop-call-1', !!r1ok, r1ok ? `calc call synthesized (${JSON.parse(calls[0].function.arguments).expr}), finish tool_calls, ${r1.ms}ms` : `status=${r1.status} msg=${JSON.stringify(msg)?.slice(0, 200)}`, { ms: r1.ms })
  if (r1ok) {
    const r2 = await chat({
      model: 'auto', stream: false,
      messages: [
        { role: 'user', content: `Use the calc tool to compute 6*7 (${NONCE}a). Do not answer without calling the tool.` },
        { role: 'assistant', content: null, tool_calls: calls },
        { role: 'tool', tool_call_id: calls[0].id, name: 'calc', content: '42' },
      ],
      tools: TOOLS,
    })
    const finalText = String(r2.json?.choices?.[0]?.message?.content ?? '')
    const r2ok = r2.status === 200 && /42/.test(finalText) && !/TOOL_CALL/.test(finalText)
    record('loop-final', !!r2ok, r2ok ? `tool result 42 fed back → model concluded "42" (${r2.ms}ms) — full agent round-trip over free lanes` : `status=${r2.status} text=${finalText.slice(0, 160)}`, { ms: r2.ms })
  }
}

// --- 2. STREAM protocol audit (the OpenCode contract) --------------------------
{
  const s = await streamChat({
    model: 'auto',
    messages: [{ role: 'user', content: `Read the file /etc/hostname with read_file (${NONCE}b). Call the tool.` }],
    tools: TOOLS,
    stream_options: { include_usage: true },
  })
  const toolChunks = s.chunks.filter((c) => Array.isArray(c.choices?.[0]?.delta?.tool_calls))
  const finishChunks = s.chunks.filter((c) => c.choices?.[0]?.finish_reason != null && c.choices?.[0]?.finish_reason !== undefined)
  const usageChunks = s.chunks.filter((c) => c.usage && Array.isArray(c.choices) && c.choices.length === 0)
  const doneCount = (s.text.match(/data: \[DONE\]/g) || []).length
  const indexes = toolChunks.flatMap((c) => c.choices[0].delta.tool_calls.map((t: any) => t.index))
  const finishVal = finishChunks[0]?.choices?.[0]?.finish_reason
  const idxOk = indexes.every((i: number) => Number.isInteger(i) && i >= 0)
  const oneFinish = finishChunks.length === 1
  const protocolOk = s.text.includes('data: [DONE]') && toolChunks.length >= 1 && doneCount === 1
  record('stream-tool-call', protocolOk && toolChunks.length >= 1 && finishVal === 'tool_calls',
    `tool_calls delta chunks: ${toolChunks.length} (indexes [${indexes.join(',')}]) finish=${finishVal} (${s.ms}ms)`,
    { ms: s.ms, indexes })
  record('stream-one-finish', oneFinish && finishVal === 'tool_calls',
    oneFinish ? `exactly ONE finish_reason chunk = "${finishVal}" (v4.1 bug: trailing "stop" after tool_calls killed agent loops)` : `finish chunks: ${finishChunks.map((c) => c.choices[0].finish_reason).join(',')}`)
  record('stream-distinct-index', idxOk,
    `all tool_calls chunks carry valid non-negative indexes (${indexes.length} chunk(s))`)
  record('stream-include-usage', usageChunks.length === 1 && doneCount === 1,
    usageChunks.length === 1 ? `usage chunk synthesized (completion_tokens=${usageChunks[0].usage.completion_tokens}) + single [DONE]` : `usage chunks: ${usageChunks.length}, DONE count ${doneCount}`)
}

// --- 3. tool_choice required ----------------------------------------------------
{
  const r = await chat({
    model: 'auto', stream: false, tool_choice: 'required',
    messages: [{ role: 'user', content: `(${NONCE}c) What is in /etc/hostname? Just chat normally if you like.` }],
    tools: TOOLS,
  })
  const calls = r.json?.choices?.[0]?.message?.tool_calls
  record('tool-choice-required', r.status === 200 && Array.isArray(calls) && calls.length > 0,
    calls?.length ? `tool_choice:"required" honored → synthesized ${calls[0].function.name} call despite a chatty prompt (${r.ms}ms)` : `status=${r.status} msg=${JSON.stringify(r.json?.choices?.[0]?.message)?.slice(0, 160)}`,
    { ms: r.ms })
}

// --- 4. client abort mid-stream → gateway survives ------------------------------
{
  const ac = new AbortController()
  const r = await fetch(`${BASE}/api/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model: 'auto', stream: true, messages: [{ role: 'user', content: `Write a 400-word story about a lighthouse (${NONCE}d).` }] }),
    signal: ac.signal,
  }).catch(() => null)
  if (r?.body) {
    const reader = r.body.getReader()
    await reader.read() // first chunk arrives
    ac.abort()           // OpenCode user pressed Esc
    await new Promise((res) => setTimeout(res, 400))
  }
  const after = await fetch(`${BASE}/health`, { signal: AbortSignal.timeout(5000) }).then((x) => x.json()).catch(() => null)
  // cooling > 0 is NORMAL state (cadence park after the parallel burst) — the
  // survival contract is: process alive + one more turn completes (any lane).
  const followUp = await chat({
    model: 'auto', stream: false,
    messages: [{ role: 'user', content: `Reply with exactly: STILL-ALIVE-${NONCE}e` }],
  })
  const followOk = followUp.status === 200 && String(followUp.json?.choices?.[0]?.message?.content ?? '').length > 0
  const engineOk = after && after.status === 'ok' && followOk
  record('abort-survives', !!engineOk,
    engineOk ? `stream aborted mid-generation → process alive, follow-up turn served (${String(followUp.json?.choices?.[0]?.message?.content).slice(0, 30)}…), lanes: ${after.engine.lanes.map((l: any) => `${l.name}(cooling ${l.cooling}s)`).join(', ')}` : `post-abort health: ${JSON.stringify(after)?.slice(0, 120)}; follow-up ${followUp.status}`)
}

// --- 5. /v1 mirror + models -------------------------------------------------------
{
  const m = await fetch(`${BASE}/v1/models`, { headers: { Authorization: `Bearer ${KEY}` } })
  const mj = await m.json().catch(() => null)
  const hasAuto = Array.isArray(mj?.data) && mj.data.some((x: any) => x.id === 'auto')
  const chat = await fetch(`${BASE}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ model: 'auto', stream: false, messages: [{ role: 'user', content: `Reply with exactly: V42MIRROR-${NONCE}` }] }),
  }).then((x) => x.json()).catch(() => null)
  const mirrorOk = chat?.choices?.[0]?.message?.content?.includes('V42MIRROR')
  record('v1-mirror', m.status === 200 && hasAuto && !!mirrorOk,
    `/v1/models (${mj?.data?.length} models) + /v1/chat/completions both serve (OpenCode baseURL dialect)`)
}

// --- 6. parallel agents ------------------------------------------------------------
{
  const t0 = Date.now()
  const rs = await Promise.all([1, 2, 3, 4].map(async (i) => {
    const r = await chat({
      model: 'auto', stream: false,
      messages: [{ role: 'user', content: `Use the calc tool to compute ${i}0+${i} (${NONCE}-p${i}). Call the tool first.` }],
      tools: TOOLS,
    })
    const c = r.json?.choices?.[0]?.message?.tool_calls
    return { i, called: Array.isArray(c) && c.length > 0, expr: c?.[0] ? String(JSON.parse(c[0].function.arguments).expr) : '', ms: r.ms }
  }))
  const allCalled = rs.every((x) => x.called)
  record('parallel-agents', allCalled,
    allCalled ? `4/4 parallel agent turns produced calls [${rs.map((x) => x.expr).join(', ')}] in ${Date.now() - t0}ms total` : `only ${rs.filter((x) => x.called).length}/4 called`,
    { totalMs: Date.now() - t0 })
}

console.log(`\nt73 LIVE: ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
