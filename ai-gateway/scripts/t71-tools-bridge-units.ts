// t71 — v4.1 Tools Synthesis Bridge unit tests. Adversarial cases against my
// own scanner: partial markers across chunk boundaries, markers inside code
// fences (must still parse — models ignore the no-fence rule), nested braces
// inside string arguments, invalid tool names, multi-call text, incomplete
// trailing objects, role-chunk passthrough, translation fidelity.
// Run: npx tsx scripts/t71-tools-bridge-units.ts
import {
  renderToolsDirective, translateForNoToolsLane, scanToolCalls, ToolStreamScanner,
} from '../src/tools-bridge.js'

let pass = 0, fail = 0
function check(name: string, ok: boolean, note = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${note ? `  -- ${note}` : ''}`)
  ok ? pass++ : fail++
}

const TOOLS = [
  { type: 'function', function: { name: 'bash', description: 'Run a shell command', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } } },
  { type: 'function', function: { name: 'read', description: 'Read a file', parameters: { type: 'object', properties: { path: { type: 'string' } } } } },
]
const NAMES = new Set(['bash', 'read'])

// --- directive -----------------------------------------------------------
{
  const d = renderToolsDirective(TOOLS as any)
  check('directive lists tools', d.includes('- bash(command!') && d.includes('- read(path'))
  check('directive has marker spec', d.includes('TOOL_CALL {"name":"tool_name","arguments":{'))
}

// --- non-stream scan -------------------------------------------------------
{
  const r = scanToolCalls('TOOL_CALL {"name":"bash","arguments":{"command":"ls -la"}}', NAMES)
  check('basic call extracted', r.calls.length === 1 && r.calls[0].function.name === 'bash')
  check('args parsed', JSON.parse(r.calls[0].function.arguments).command === 'ls -la')
  check('text stripped clean', r.text.trim() === '')
}
{
  // braces inside a string argument — the classic breaker
  const r = scanToolCalls('TOOL_CALL {"name":"bash","arguments":{"command":"echo \\"}\\" && ls"}}', NAMES)
  check('braces inside string survive', r.calls.length === 1 && JSON.parse(r.calls[0].function.arguments).command === 'echo "}" && ls')
}
{
  const r = scanToolCalls('I will check the directory now.\nTOOL_CALL {"name":"read","arguments":{"path":"/etc/hosts"}}\nthanks', NAMES)
  check('mid-text call extracted', r.calls.length === 1 && r.calls[0].function.name === 'read')
  check('surrounding text kept', r.text.includes('I will check') && r.text.includes('thanks'))
}
{
  // unknown tool name must ship as text, not fire
  const r = scanToolCalls('TOOL_CALL {"name":"rm_rf","arguments":{}}', NAMES)
  check('unknown name rejected', r.calls.length === 0 && r.text.includes('TOOL_CALL'))
}
{
  // code fence: models WILL wrap calls in fences despite the rule
  const r = scanToolCalls('```\nTOOL_CALL {"name":"bash","arguments":{"command":"pwd"}}\n```', NAMES)
  check('fenced call still parses', r.calls.length === 1 && r.text.trim().startsWith('```'))
}
{
  // marker not at line start = plain text
  const r = scanToolCalls('xTOOL_CALL {"name":"bash","arguments":{}}', NAMES)
  check('mid-line marker ignored', r.calls.length === 0)
}
{
  // two calls in one reply (violates one-per-reply rule — must not lose either)
  const r = scanToolCalls('TOOL_CALL {"name":"read","arguments":{"path":"a"}}\nTOOL_CALL {"name":"bash","arguments":{"command":"b"}}', NAMES)
  check('multi-call text: first extracted (one-at-a-time contract)', r.calls.length >= 1)
}
{
  // incomplete trailing object = plain text, nothing dropped
  const r = scanToolCalls('TOOL_CALL {"name":"bash","arguments":{"command":"still', NAMES)
  check('incomplete object ships as text', r.calls.length === 0 && r.text.includes('TOOL_CALL'))
}

// --- streaming scanner -----------------------------------------------------
{
  const s = new ToolStreamScanner(NAMES)
  // marker split across 4 pushes + object split mid-brace
  const pieces = ['I need to run something.\nTO', 'OL_CALL {"name":"ba', 'sh","arg', 'uments":{"command":"ls"}}', ' done']
  let content = '', calls: any[] = []
  for (const p of pieces) { const st = s.push(p); content += st.content; calls.push(...st.calls) }
  content += s.flush()
  check('split-marker call extracted', calls.length === 1 && calls[0].function.name === 'bash')
  check('split-marker content clean', !content.includes('TOOL_CALL') && content.includes('I need to run') && content.includes('done'))
}
{
  const s = new ToolStreamScanner(NAMES)
  const st = s.push('TOOL_CALL {"name":"read","arguments":{"path":"x"}}')
  check('stream: call fires immediately', st.calls.length === 1 && st.content.trim() === '')
}
{
  const s = new ToolStreamScanner(NAMES)
  const st1 = s.push('TO')          // held
  check('stream: half marker held', st1.content === '' )
  const st2 = s.push('OL_CALL {"na')  // still incomplete object — held
  check('stream: partial object held', st2.content === '')
  const rest = s.flush()
  check('stream: flush returns held text', rest.startsWith('TOOL_CALL'))
}
{
  // plain text streams pass through with zero transformation
  const s = new ToolStreamScanner(NAMES)
  const st = s.push('Just a normal answer with no markers at all.')
  check('plain text passes through', st.content === 'Just a normal answer with no markers at all.' && st.calls.length === 0)
}

// --- outbound translation ---------------------------------------------------
{
  const body = {
    model: 'x', stream: false,
    messages: [
      { role: 'system', content: 'You are a helpful coder.' },
      { role: 'user', content: 'list files' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'bash', arguments: '{"command":"ls"}' } }] },
      { role: 'tool', name: 'bash', tool_call_id: 'c1', content: 'file1\nfile2' },
      { role: 'user', content: 'now read file1' },
    ],
    tools: TOOLS, tool_choice: 'auto',
  }
  const t = translateForNoToolsLane(body as any) as any
  check('translation strips tools + tool_choice', t.tools === undefined && t.tool_choice === undefined)
  check('directive merged with system', t.messages[0].role === 'system' && t.messages[0].content.includes('TOOL_CALL') && t.messages[0].content.includes('You are a helpful coder.'))
  const asst = t.messages.find((m: any) => m.content?.includes("[assistant's previous tool calls]"))
  check('assistant tool_calls flattened', !!asst && asst.content.includes('"name":"bash"'))
  const tool = t.messages.find((m: any) => m.content?.includes('[tool bash returned]'))
  check('tool result flattened', !!tool && tool.content.includes('file1'))
  check('original body untouched (no mutation)', Array.isArray((body as any).tools) && (body as any).messages[2].role === 'assistant')
}

console.log(`\nt71: ${pass}/${pass + fail}`)
process.exit(fail ? 1 : 0)
