// ===========================================================================
// t72 — VERITAS v4.2 protocol-fix unit suite.
//
// Red-team findings under test (all v4.2):
//   F2  tool_choice "required" / named function → directive forces a call
//   F3  response_format json_object / json_schema → directive + stripped
//   F18 multi-call extraction (text + stream) with call order preserved
// ===========================================================================
import { renderToolsDirective, translateForNoToolsLane, scanToolCalls, ToolStreamScanner } from '../src/tools-bridge.js'
import { planV3 } from '../src/auto-v3.js'

let pass = 0, fail = 0
function ok(cond: boolean, name: string) {
  if (cond) { pass++; console.log(`PASS ${name}`) }
  else { fail++; console.log(`FAIL ${name}`) }
}

const TOOLS = [
  { type: 'function', function: { name: 'get_weather', description: 'Get current weather for a city', parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] } } },
  { type: 'function', function: { name: 'calc', description: 'Evaluate an arithmetic expression', parameters: { type: 'object', properties: { expr: { type: 'string' } }, required: ['expr'] } } },
]

// --- F2: tool_choice -------------------------------------------------------
{
  const d1 = renderToolsDirective(TOOLS, { forcedTool: '' })
  ok(d1.includes('REQUIRES a tool call'), 'tool_choice "required" forces the call in the directive')
  const d2 = renderToolsDirective(TOOLS, { forcedTool: 'calc' })
  ok(d2.includes('specifically calc'), 'named tool_choice pins the exact tool')
  const body = { model: 'auto', tools: TOOLS, tool_choice: { type: 'function', function: { name: 'calc' } }, messages: [{ role: 'user', content: '4+4' }] }
  const t = translateForNoToolsLane(body as any) as any
  ok(typeof t.messages[0]?.content === 'string' && t.messages[0].content.includes('specifically calc'), 'translation folds named tool_choice into the system directive')
  ok(t.tool_choice === undefined, 'tool_choice stripped from upstream body')
  const plain = translateForNoToolsLane({ model: 'auto', tools: TOOLS, messages: [{ role: 'user', content: 'hi' }] } as any) as any
  ok(!plain.messages[0].content.includes('REQUIRES'), 'no forced line when tool_choice absent')
}
// --- F3: response_format ---------------------------------------------------
{
  const body = { model: 'auto', tools: TOOLS, response_format: { type: 'json_object' }, messages: [{ role: 'user', content: 'extract' }] }
  const t = translateForNoToolsLane(body as any) as any
  ok(t.messages[0].content.includes('JSON MODE'), 'json_object becomes a JSON MODE directive line')
  ok(t.response_format === undefined, 'response_format stripped from upstream body')
  const body2 = { model: 'auto', tools: TOOLS, response_format: { type: 'json_schema', json_schema: { schema: { type: 'object', properties: { a: { type: 'number' } } } } }, messages: [{ role: 'user', content: 'extract' }] }
  const t2 = translateForNoToolsLane(body2 as any) as any
  ok(t2.messages[0].content.includes('JSON MODE') && t2.messages[0].content.includes('"properties"'), 'json_schema embeds the schema itself')
}
// --- F18: multi-call extraction ---------------------------------------------
{
  const twoCalls = `Let me check both.\nTOOL_CALL {"name":"calc","arguments":{"expr":"6*7"}}\nTOOL_CALL {"name":"get_weather","arguments":{"city":"Tokyo"}}`
  const scan = scanToolCalls(twoCalls, new Set(['calc', 'get_weather']))
  ok(scan.calls.length === 2, 'full-text scan extracts BOTH calls in one reply')
  ok(scan.calls[0].function.name === 'calc' && scan.calls[1].function.name === 'get_weather', 'multi-call order preserved (server assigns index by this order)')
  ok(JSON.parse(scan.calls[0].function.arguments).expr === '6*7', 'call 1 arguments intact')
  ok(!scan.text.includes('TOOL_CALL'), 'both call regions removed from shipped text')
}
{
  // streamed in awkward chunks: marker split across pushes, args split mid-string
  const sc = new ToolStreamScanner(new Set(['calc', 'get_weather']))
  const pieces = [
    'Let me check both.\n',
    'TOOL', '_CALL {"na', 'me":"calc","argu', 'ments":{"expr":"6*7"}}\n',
    'Sure! TOOL_CALL {"name":"get_weather","argum', 'ents":{"city":"Tok', 'yo"}}',
  ]
  const calls: any[] = []
  let text = ''
  for (const p of pieces) { const s = sc.push(p); text += s.content; calls.push(...s.calls) }
  text += sc.flush()
  ok(calls.length === 2, 'stream scanner extracts both calls across split chunks')
  ok(calls[0].function.name === 'calc' && calls[1].function.name === 'get_weather', 'streamed multi-call order preserved for per-index emission')
  ok(JSON.parse(calls[1].function.arguments).city === 'Tokyo', 'split-mid-string arguments reassembled intact')
  ok(text.includes('Let me check both.') && text.includes('Sure!') && !text.includes('TOOL_CALL'), 'non-call text streamed clean (prefix sentences ship, zero marker leakage)')
  // v4.2 anchor: prose mention must NOT fire, punctuation-prefixed call MUST fire
  const prose = scanToolCalls('The wire format is TOOL_CALL {"name":"calc","arguments":{"expr":"1+1"}} documented here', new Set(['calc']))
  ok(prose.calls.length === 0, 'prose mention of the marker does NOT fire (no terminal punctuation)')
  const prefixed = scanToolCalls('Sure! TOOL_CALL {"name":"calc","arguments":{"expr":"1+1"}}', new Set(['calc']))
  ok(prefixed.calls.length === 1, 'sentence-punctuation-prefixed call fires (real model behavior)')
  const inline = scanToolCalls('Sure, calculating TOOL_CALL {"name":"calc","arguments":{"expr":"1+1"}}', new Set(['calc']))
  ok(inline.calls.length === 0, 'comma-joined inline mention does not fire (too ambiguous)')
}

// --- v4.2 trap classifier ------------------------------------------------------
{
  const trap = planV3([{ role: 'user', content: 'A bat and a ball cost 1100 rs in total. The bat costs 1000 rs more than the ball. How many rs does the BALL cost? (t72)' }])
  ok(trap.useBoard && trap.caps.includes('reasoning'), 'bat-ball trap classifies as a reasoning board turn (was: plain, trap answer shipped unvoted)')
  const normal = planV3([{ role: 'user', content: 'What is 17*23+4? Answer with the number only. (t72)' }])
  ok(normal.useXv && !normal.useBoard, 'pure arithmetic still goes to executable XV (not board)')
  const plain = planV3([{ role: 'user', content: 'Write a 200-word story about a comet. (t72)' }])
  ok(!plain.useXv && !plain.useBoard, 'creative writing stays a plain turn (no overhead)')
}

console.log(`\nt72: ${pass}/${pass + fail}`)
process.exit(fail === 0 ? 0 : 1)
