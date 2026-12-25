// ===========================================================================
// tools-bridge.ts — v4.1 TOOLS SYNTHESIS BRIDGE (the "impossible" feature).
//
// Red-team finding: the free pool (pollinations + zai CLI) has NO native
// tool calling. A coding agent (OpenCode) is 100% function calls — bash,
// read, edit, grep are all tool_calls. Without tools the agent cannot
// build ANYTHING. Native-tools lanes (Groq/GitHub/Gemini/OpenRouter) pass
// through untouched; every plain-text lane gets synthesized tool calling:
//
//   OUTBOUND  tools[]      → one compact SYSTEM directive (names, params,
//                            one-line purpose — token-efficient, injected
//                            as the first message so it survives truncation)
//   OUTBOUND  tool history (role:"tool", assistant tool_calls) → plain-text
//                            transcript lines the model can read natively
//   INBOUND   model text containing TOOL_CALL {…} → native OpenAI tool_calls
//                            (non-stream: message.tool_calls + finish_reason
//                            "tool_calls"; stream: tool_calls delta chunks
//                            emitted the moment the object completes)
//
// Wire format the model is instructed to emit (chosen for parseability):
//   TOOL_CALL {"name":"<tool>","arguments":{…}}
//
// Extraction is defensive by red-team default: line-start anchored,
// balanced-brace scan with string/escape awareness, JSON parse, name must
// exist in the advertised tool set. Anything malformed ships as plain text.
// ===========================================================================

export interface ToolDef { type: string; function: { name: string; description?: string; parameters?: any } }
export interface ToolCall { id: string; type: 'function'; function: { name: string; arguments: string } }

const MARK = 'TOOL_CALL'

// v4.2 marker anchor: line start always fires; additionally a marker that
// follows sentence punctuation ('Sure!', 'Let me check.', 'Here:') fires too
// — live-caught: models prefix calls with a short confirmation sentence on
// the SAME line, and the strict line-start-only anchor converted those into
// leaked prose (agent turn dead). Prose like "the format is TOOL_CALL" still
// does not fire (no terminal punctuation before the marker).
function markerAnchored(textBefore: string): boolean {
  if (textBefore.length === 0) return true
  const prev = textBefore[textBefore.length - 1]
  if (prev === '\n' || prev === '\r') return true
  const trimmed = textBefore.replace(/\s+$/, '')
  const last = trimmed[trimmed.length - 1]
  return last === '.' || last === '!' || last === '?' || last === ':' || last === ';'
}

function markerAnchoredAt(text: string, at: number): boolean {
  return markerAnchored(text.slice(Math.max(0, at - 32), at))
}

// --- directive rendering -----------------------------------------------------

/** Compact single-line schema summary: "name(param:type, …) — purpose". */
function toolLine(t: ToolDef): string {
  const f = t.function
  const params = f.parameters?.properties ?? {}
  const req = new Set(Array.isArray(f.parameters?.required) ? f.parameters.required : [])
  const sig = Object.entries(params).map(([k, v]: [string, any]) =>
    `${k}${req.has(k) ? '!' : ''}:${String(v?.type ?? 'any')}`).join(', ')
  const desc = String(f.description ?? '').split('\n')[0].slice(0, 110)
  return `${f.name}(${sig})${desc ? ` — ${desc}` : ''}`
}

/** The SYSTEM directive injected before the conversation for no-tools lanes.
 * v4.2: optional tool_choice / response_format context from the client is
 * folded in — OpenCode sends tool_choice:"required" on structured steps and
 * response_format json_object on extraction steps; ignoring either produced
 * plain-chat replies exactly where the agent needed a call / a JSON object. */
export function renderToolsDirective(tools: ToolDef[], opts?: { forcedTool?: string; jsonMode?: boolean; jsonSchema?: unknown }): string {
  const lines = tools.slice(0, 60).map(toolLine)
  const out = [
    'You are a tool-calling assistant connected to a runtime. To execute a tool, output a line in EXACTLY this format:',
    `${MARK} {"name":"tool_name","arguments":{…valid JSON…}}`,
    'Available tools:',
    ...lines.map((l) => `- ${l}`),
    'Rules:',
    '- The moment you decide to act, output the TOOL_CALL line. Do NOT describe what you would do — CALL it.',
    '- One tool call per reply. The runtime executes it and returns the result as the next message; then continue.',
    '- To just talk to the user, write normal text (no TOOL_CALL line).',
    '- The line must start at the beginning of a line. Never wrap it in code fences.',
    // t80 live-catch (OpenCode field test): after a tool returns success
    // ("Wrote file successfully"), the lane re-emitted the SAME call every
    // turn — the transcript gave it no completion rule, so the agent looped
    // writing the same file 9x until timeout. A tool result with status
    // success/error/close is a FINISHED step: do not repeat it. The task is
    // done when every step succeeded; then answer the user directly.
    '- TASK COMPLETION: once the tool results show the requested work SUCCEEDED, STOP calling tools. Reply to the user directly with a short summary of what was done and any output. Never repeat a tool call that already succeeded.',
    '- If a tool result shows an error, fix the arguments and call it again (max 2 retries), then explain the failure to the user.',
  ]
  if (opts?.forcedTool !== undefined) {
    out.push(`The runtime REQUIRES a tool call in this reply${opts.forcedTool ? ` — specifically ${opts.forcedTool}` : ''}. Respond with nothing except the TOOL_CALL line.`)
  }
  if (opts?.jsonMode) {
    out.push('JSON MODE: your ENTIRE reply must be one valid JSON object. No prose, no markdown fences, no commentary.')
    if (opts.jsonSchema) {
      out.push(`It must conform to this JSON Schema: ${JSON.stringify(opts.jsonSchema).slice(0, 2000)}`)
    }
  }
  return out.join('\n')
}

// --- outbound: request translation --------------------------------------------

/**
 * Translate an OpenAI chat request for a lane that cannot speak tools.
 * Returns a NEW body (never mutates): tools stripped, directive injected,
 * tool history flattened to readable transcript lines.
 */
export function translateForNoToolsLane(body: Record<string, unknown>): Record<string, unknown> {
  const tools = Array.isArray(body.tools) ? (body.tools as ToolDef[]) : []
  // v4.2 tool_choice: "required" / {type:"function",function:{name}} forces
  // a call; the directive tells the model exactly that instead of silently
  // dropping the field (OpenCode's structured steps never fired).
  const tc = body.tool_choice as any
  let forcedTool: string | undefined
  if (tc === 'required') forcedTool = ''
  else if (tc && typeof tc === 'object' && tc.type === 'function' && typeof tc.function?.name === 'string') {
    forcedTool = tc.function.name
  }
  // v4.2 response_format: json_object / json_schema → directive (json_schema
  // ships the schema itself; free lanes would otherwise answer prose).
  const rf = body.response_format as any
  const jsonMode = rf?.type === 'json_object' || rf?.type === 'json_schema'
  const jsonSchema = rf?.type === 'json_schema' ? rf.json_schema?.schema : undefined
  const directive = renderToolsDirective(tools, { forcedTool, jsonMode, jsonSchema })
  const messages = (Array.isArray(body.messages) ? body.messages : []).map((m: any) => {
    // assistant message carrying tool_calls → transcript line
    if (m?.role === 'assistant' && Array.isArray(m.tool_calls)) {
      const calls = (m.tool_calls as any[]).map((c) => {
        let args: unknown = {}
        try { args = JSON.parse(String(c?.function?.arguments ?? '{}')) } catch { args = {} }
        return `${MARK} ${JSON.stringify({ name: String(c?.function?.name ?? ''), arguments: args })}`
      }).join('\n')
      const said = typeof m.content === 'string' ? m.content.trim() : ''
      return { role: 'user', content: `[assistant's previous tool calls]\n${calls}${said ? `\n[and said] ${said}` : ''}` }
    }
    // tool result message → transcript line
    if (m?.role === 'tool') {
      const name = String(m.name ?? m.tool_call_id ?? 'tool')
      const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')
      return { role: 'user', content: `[tool ${name} returned]\n${content}` }
    }
    return m
  })
  // inject the directive as the FIRST system message; merge with any existing
  // leading system message rather than stacking two system turns
  const out: any[] = [{ role: 'system', content: directive }, ...messages]
  if (out[1]?.role === 'system' && typeof out[1].content === 'string') {
    out[0] = { role: 'system', content: `${directive}\n\n${out[1].content}` }
    out.splice(1, 1)
  }
  const clean: Record<string, unknown> = { ...body, messages: out }
  delete clean.tools
  delete clean.tool_choice
  delete clean.parallel_tool_calls
  if (jsonMode) delete clean.response_format // translated to the directive — never forwarded raw
  return clean
}

// --- inbound: scan model text for TOOL_CALL objects ----------------------------

let callSeq = 0
function nextCallId(): string {
  callSeq = (callSeq + 1) % 100_000
  return `call_v41_${Date.now().toString(36)}_${callSeq}`
}

/** Parse one `{…}` region starting at `j` (must be '{'). Returns end index or
 *  -1 while the object is still incomplete (unbalanced braces). */
function scanBalanced(text: string, j: number): number {
  let depth = 0, str = false, esc = false
  for (let k = j; k < text.length; k++) {
    const ch = text[k]
    if (esc) { esc = false; continue }
    if (ch === '\\') { esc = true; continue }
    if (ch === '"') { str = !str; continue }
    if (str) continue
    if (ch === '{') depth++
    else if (ch === '}') { depth--; if (depth === 0) return k + 1 }
  }
  return -1
}

export interface ToolScanResult {
  calls: ToolCall[]
  text: string   // model text with valid TOOL_CALL regions removed
}

/**
 * Full-text scan (non-streaming): extract every complete TOOL_CALL object.
 * Incomplete trailing markers ship as plain text (nothing silently dropped).
 */
export function scanToolCalls(text: string, knownToolNames?: Set<string>): ToolScanResult {
  const calls: ToolCall[] = []
  let out = ''
  let i = 0
  while (i < text.length) {
    const at = text.indexOf(MARK, i)
    if (at === -1) { out += text.slice(i); break }
    const lineOk = markerAnchoredAt(text, at)
    let j = at + MARK.length
    while (j < text.length && /\s/.test(text[j])) j++
    const end = j < text.length && text[j] === '{' ? scanBalanced(text, j) : -1
    let consumed = false
    if (lineOk && end > j) {
      try {
        const obj = JSON.parse(text.slice(j, end))
        const name = String(obj?.name ?? '')
        if (name && (!knownToolNames || knownToolNames.has(name))) {
          let args = obj.arguments ?? {}
          if (typeof args !== 'object' || args === null) args = { value: args }
          calls.push({ id: nextCallId(), type: 'function', function: { name, arguments: JSON.stringify(args) } })
          let after = end
          if (text[after] === '\r') after++
          if (text[after] === '\n') after++
          out += text.slice(i, at)
          i = after
          consumed = true
        }
      } catch { /* malformed — falls through as plain text */ }
    }
    if (!consumed) { out += text.slice(i, at + MARK.length); i = at + MARK.length }
  }
  return { calls, text: out }
}

// --- inbound: streaming scanner -----------------------------------------------

export interface StreamScanStep { content: string; calls: ToolCall[] }

/**
 * Incremental scanner for live streams. push() returns the content that is
 * safe to emit NOW plus any tool calls that completed in this step; text that
 * might be the start of a TOOL_CALL marker (or an in-flight object) is held
 * back so no half-marker leaks to the client. flush() returns whatever is
 * still held once the stream ends. Zero-copy on non-agent streams: the server
 * only instantiates this when the request carried tools.
 */
export class ToolStreamScanner {
  private buf = ''      // unemitted text (everything from `offset` onward)
  private offset = 0    // processed index inside buf — ALWAYS advanced before a hold
  private allCalls: ToolCall[] = []
  constructor(private known?: Set<string>) {}

  push(delta: string): StreamScanStep {
    this.buf += delta
    let content = ''
    const calls: ToolCall[] = []
    for (;;) {
      const at = this.buf.indexOf(MARK, this.offset)
      if (at === -1) {
        // no marker ahead — but the buffer may END with a partial marker
        // prefix ('TO', 'TOOL_', …): hold it back or the call would be lost
        let holdLen = 0
        for (let len = Math.min(MARK.length - 1, this.buf.length - this.offset); len > 0; len--) {
          if (this.buf.endsWith(MARK.slice(0, len))) { holdLen = len; break }
        }
        const emitEnd = this.buf.length - holdLen
        if (emitEnd > this.offset) { content += this.buf.slice(this.offset, emitEnd); this.offset = emitEnd }
        break
      }
      if (at > this.offset) { content += this.buf.slice(this.offset, at); this.offset = at }
      const lineOk = markerAnchoredAt(this.buf, at)
      if (!lineOk) { content += MARK; this.offset = at + MARK.length; continue }
      let j = at + MARK.length
      while (j < this.buf.length && /\s/.test(this.buf[j])) j++
      if (j >= this.buf.length) break // marker still forming — hold (offset already at marker)
      if (this.buf[j] !== '{') { content += MARK; this.offset = at + MARK.length; continue }
      const end = scanBalanced(this.buf, j)
      if (end === -1) break // object in flight — hold (offset already at marker)
      let consumed = false
      try {
        const obj = JSON.parse(this.buf.slice(j, end))
        const name = String(obj?.name ?? '')
        if (name && (!this.known || this.known.has(name))) {
          let args = obj.arguments ?? {}
          if (typeof args !== 'object' || args === null) args = { value: args }
          const call: ToolCall = { id: nextCallId(), type: 'function', function: { name, arguments: JSON.stringify(args) } }
          calls.push(call); this.allCalls.push(call)
          let after = end
          if (this.buf[after] === '\r') after++
          if (this.buf[after] === '\n') after++
          this.offset = after
          consumed = true
        }
      } catch { /* malformed — falls through as plain text */ }
      if (!consumed) { content += MARK; this.offset = at + MARK.length }
    }
    return { content, calls }
  }

  /** End of stream: any held text was never a valid call — emit as content. */
  flush(): string {
    const rest = this.buf.slice(this.offset)
    this.offset = this.buf.length
    return rest
  }

  get callCount(): number { return this.allCalls.length }
}
