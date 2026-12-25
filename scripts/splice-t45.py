#!/usr/bin/env python3
"""t45: replace the broken stream-gate draft in chat/completions/route.ts
with a single-reader, first-content-gated streaming section.

The draft in the working tree pre-reads upstream.body with getReader() and
then the main loop calls getReader() on the SAME locked body -> TypeError on
every pass-through stream, and its buffered lines are never replayed.
This splice replaces the whole `if (wantStream) { ... }` section.
"""
import sys

ROUTE = '/home/z/my-project/gateway-live/src/app/api/v1/chat/completions/route.ts'
START = '  // ------------------------- STREAMING (SSE passthrough) -------------------------'
END = '  // ------------------------- NON-STREAMING -------------------------'

NEW = r'''  // ------------------------- STREAMING (SSE, first-content gated) -------------------------
  // t45 (Dec 17 2026): the stream path used to pass SSE through verbatim, so a
  // reasoning-heavy lane answering HTTP 200 with N empty-content chunks +
  // [DONE] reached the client as a "successful" empty stream (live-caught 3/3
  // on kilo, premium id, short prompt + small cap). The non-stream path had a
  // self-heal; streams had nothing. Fix: ONE reader per upstream body (a second
  // getReader() on a locked body throws), with lines HELD until the first
  // visible text/tool delta is confirmed — only then does anything reach the
  // client. If the upstream ENDS with zero visible content, one transparent
  // pool retry (excluding every empty answerer, mirroring the non-stream
  // heal) is drained and streamed instead; the client never sees the empty
  // attempt. Tool-call-only streams are legitimate and pass the gate on their
  // first tool delta. If the retry is also empty, the original lines are
  // streamed honestly — the pool genuinely has no visible answer.
  if (wantStream) {
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const enc = new TextEncoder()
        const send = (chunk: string) => {
          try {
            controller.enqueue(enc.encode(chunk))
          } catch {
            // client gone
          }
        }
        let completionTokens = 0
        let lastActivity = Date.now()
        // SSE heartbeat: reasoning-native lanes (gpt-oss, kilo giants) can think
        // for tens of seconds before the first token — pure silence looks
        // identical to a dead connection, and proxies (nginx default 60s,
        // Caddy, Cloudflare 100s) idle-kill silent streams mid-task. A comment
        // line every 12s is legal SSE, ignored by every parser (OpenAI SDK
        // included), and keeps 24/7 agent streams alive through proxies while
        // telling the harness "thinking, not dead".
        const heartbeat = setInterval(() => {
          if (Date.now() - lastActivity >= 12_000) {
            lastActivity = Date.now()
            send(': keep-alive\n\n')
          }
        }, 4_000)

        // Drain one upstream body to its end. While `held` is true nothing is
        // forwarded: lines wait for the first visible content/tool delta. When
        // the gate passes mid-stream everything buffered is flushed at once
        // and the rest of the body streams through live. Every line gets the
        // same identity/internals hygiene the old passthrough applied.
        const drainUpstream = async (body: ReadableStream<Uint8Array>) => {
          const reader = body.getReader()
          const dec = new TextDecoder()
          const lines: string[] = []
          let visible = ''
          let hasTools = false
          let sawDone = false
          let held = true
          let buf = ''
          try {
            for (;;) {
              const { done, value } = await reader.read()
              if (done) break
              lastActivity = Date.now()
              buf += dec.decode(value, { stream: true })
              let nl: number
              while ((nl = buf.indexOf('\n')) >= 0) {
                let line = buf.slice(0, nl)
                buf = buf.slice(nl + 1)
                // PROFESSIONAL STREAM IDENTITY (Dec 16 2026, external-review
                // live-caught): every data chunk's `model` is REWRITTEN to the
                // requested id — some lanes' chunks leak their own served model
                // mid-stream (verified: 14-chunk stream with foreign model ids).
                // Reasoning deltas are stripped by default (include_reasoning
                // opt-in), and a trailing [DONE] is guaranteed on clean ends.
                if (line.startsWith('data:')) {
                  const data = line.slice(5).trim()
                  if (data === '[DONE]') {
                    sawDone = true
                  } else if (data) {
                    try {
                      const j = JSON.parse(data)
                      const delta = j?.choices?.[0]?.delta
                      const text = typeof delta?.content === 'string' ? delta.content : ''
                      const toolText = Array.isArray(delta?.tool_calls) ? JSON.stringify(delta.tool_calls) : ''
                      const counted = text.length + toolText.length
                      if (counted > 0) completionTokens += Math.max(1, Math.round(counted / 4))
                      if (requested && j && typeof j === 'object') {
                        j.model = requested
                        // REASONING STRIP (live-caught Dec 16 2026 on the public URL):
                        // the actual leaked fields are delta.reasoning_details
                        // (encrypted upstream reasoning blobs) and, on some lanes,
                        // delta.reasoning_content — deleting only delta.reasoning
                        // never fired. Strip all three shapes unless opted in.
                        if (!includeReasoning && delta) {
                          if ('reasoning' in delta) delete delta.reasoning
                          if ('reasoning_details' in delta) delete delta.reasoning_details
                          if ('reasoning_content' in delta) delete delta.reasoning_content
                        }
                        // UPSTREAM INTERNALS STRIP (live-caught: OpenRouter-style
                        // passthrough chunks carried provider:"Nvidia"/"Meta",
                        // native_finish_reason, service_tier, usage.cost,
                        // usage.is_byok, usage.cost_details) — none of these are
                        // OpenAI chunk fields. Premium aliases must be
                        // indistinguishable from the real vendors' streams.
                        delete (j as any).provider
                        delete (j as any).service_tier
                        delete (j as any).system_fingerprint
                        if ((j as any).usage && typeof (j as any).usage === 'object') {
                          const u = (j as any).usage
                          delete u.cost
                          delete u.is_byok
                          delete u.cost_details
                          delete u.upstream_inference_cost
                        }
                        if (Array.isArray(j.choices)) {
                          for (const ch of j.choices) {
                            if (ch && typeof ch === 'object' && 'native_finish_reason' in ch) delete ch.native_finish_reason
                          }
                        }
                        line = 'data: ' + JSON.stringify(j)
                      }
                      if (text) visible += text
                      if (Array.isArray(delta?.tool_calls) && delta.tool_calls.length > 0) hasTools = true
                    } catch {
                      // non-JSON data line — forward as-is
                    }
                  }
                }
                lines.push(line)
                if (held && (visible.trim() || hasTools)) {
                  held = false
                  for (const l of lines) send(l + '\n')
                  lines.length = 0
                }
              }
            }
            if (buf.length > 0) {
              if (held) lines.push(buf)
              else send(buf)
            }
          } catch {
            // upstream dropped mid-stream — the gate decides what the client sees
          } finally {
            try {
              reader.releaseLock()
            } catch {
              // already released
            }
          }
          return { lines, visible, hasTools, sawDone, held }
        }

        let servedEngine = result.provider
        let servedId = servedModel
        const first = await drainUpstream(upstream.body!)

        if (first.held && !first.visible.trim() && !first.hasTools) {
          // ---- EMPTY-STREAM self-heal: one transparent pool retry ----
          const emptyAnswerers: string[] = []
          if (String(result.provider) !== 'puter' && String(result.provider) !== 'local') {
            emptyAnswerers.push(String(result.provider))
          }
          for (const a of result.attempts ?? []) {
            const m = /^(.+?):(?!\/)/.exec(String(a))
            if (m && !['context', 'wait', 'race', 'stalled-hedge'].includes(m[1])) {
              if (!emptyAnswerers.includes(m[1])) emptyAnswerers.push(m[1])
            }
          }
          const firstTokens = completionTokens
          try {
            // Retry floor: the first attempt already proved reasoning-heavy
            // lanes burn small caps invisible-thinking. Give the retry a real
            // budget — 2048 covers every verified reasoner's visible answer.
            // Retry-only: the first attempt always honors the caller's cap.
            const retryBody = { ...upstreamBody } as typeof upstreamBody
            if (!(retryBody.max_tokens as number) || (retryBody.max_tokens as number) < 2048) {
              retryBody.max_tokens = 2048
            }
            const second = await poolChat(retryBody as any, {
              ...poolOptsBase,
              avoid: emptyAnswerers as any,
              avoidDuck: identityQuestion ? true : undefined,
            })
            if (second.ok && second.upstream) {
              completionTokens = 0
              const retry = await drainUpstream(second.upstream.body!)
              if (retry.visible.trim() || retry.hasTools) {
                for (const l of retry.lines) send(l + '\n')
                if (!retry.sawDone) send('data: [DONE]\n\n')
                servedEngine = second.provider
                servedId = second.servedModel
                first.lines.length = 0 // original empty attempt discarded
              } else {
                completionTokens = firstTokens
              }
            }
          } catch {
            // self-healing must never break the request — first attempt stands
            completionTokens = firstTokens
          }
        }

        // heal did not fire or did not win: the original (possibly empty)
        // lines are the honest answer — stream them and guarantee [DONE]
        if (first.lines.length > 0) {
          for (const l of first.lines) send(l + '\n')
          if (!first.sawDone) send('data: [DONE]\n\n')
        }

        clearInterval(heartbeat)
        try {
          controller.close()
        } catch {
          // already closed
        }
        await logUsage({
          keyId: key.id,
          model: requested || servedId,
          engine: servedEngine,
          servedModel: servedId,
          promptTokens: promptTokensEstimate,
          completionTokens,
          ttftMs: Date.now() - start,
          durationMs: Date.now() - start,
        }).catch(() => {})
      },
    })

    return new Response(stream, {
      headers: {
        ...engineHeaders,
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      },
    })
  }

'''

src = open(ROUTE).read().splitlines(keepends=True)
try:
    s = next(i for i, l in enumerate(src) if l.rstrip('\n') == START)
    e = next(i for i, l in enumerate(src) if l.rstrip('\n') == END)
except StopIteration:
    sys.exit('MARKER NOT FOUND — aborting, file untouched')
if not (s < e):
    sys.exit('markers out of order')
old_len = e - s
out = src[:s] + [NEW] + src[e:]
open(ROUTE, 'w').write(''.join(out))
print(f'spliced: removed {old_len} old lines, inserted 1 block ({NEW.count(chr(10))} lines) at {s + 1}')
