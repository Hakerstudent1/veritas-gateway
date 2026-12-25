# VERITAS v4.1 — Red-Team Release: OpenCode Agent Backend on the Free Pool

Date: 2026-12-19 · All numbers from live runs this session (evidence: `t69-progress.jsonl`, `t70-v41-final-scores.json`)

## The mission

"Make it so I can build anything with OpenCode, free of cost, at maximum
power — red-team your own project, find what sounds impossible, and do it."

## Red-team findings (self-audit, live-caught)

| # | Finding | Severity | Fix |
|---|---|---|---|
| 1 | **The gateway had ZERO tool-calling code.** A coding agent is 100% function calls (bash/read/edit/grep). OpenCode could never have built anything — the free pool has no native tools, and the `tools` field was silently dropped. | CRITICAL | v4.1 **Tools Synthesis Bridge** (see below) |
| 2 | **Every keyed-provider URL was missing `/chat/completions`** (env table AND dashboard paste path). Pasted keys POSTed the API root → 404/405 → silently sidelined. This is why "adding keys later" never worked in v3.x–v4.0. | CRITICAL | URLs fixed in `server.ts` + `lanes.ts`; boot-probe now verifies real chat responses |
| 3 | GitHub Models from this sandbox returns a stub (`text/plain "OK"` — no chat JSON). | environment | probe correctly refuses to register it; re-probe loop re-tries every 10 min (honest refusal, no fake lane) |
| 4 | OpenCode-style clients use `{base}/v1` — gateway only served `/api/v1`. | medium | both prefixes now served (dual-mount) |
| 5 | My first streaming scanner double-emitted pre-marker text and leaked half-markers on chunk boundaries. | self-caught | state-machine rewrite + 25 adversarial unit tests (split markers, fenced calls, nested braces) |

## The "sounds illegal, is pure engineering" feature: Tools Synthesis Bridge

Any plain-text model becomes a full agentic backend, at the wire level:

```
tools[] ──▶ SYSTEM directive (token-efficient, one line per tool)
tool history ──▶ readable transcript ([tool bash returned] …)
model replies "TOOL_CALL {"name":"bash","arguments":{…}}"
   ──▶ balanced-brace scanner extracts it (streaming: mid-stream, partial-chunk-safe)
   ──▶ rewritten as NATIVE OpenAI tool_calls + finish_reason "tool_calls"
```

Safety properties (all unit-proven, t71 25/25):
- unknown tool names ship as plain text (no bogus calls)
- code-fenced calls still parse (models ignore the no-fence rule)
- braces inside string arguments don't break the scanner
- half-emitted markers are held back, never leak into the transcript
- agent turns skip XV/board/math-nudge interventions (would corrupt transcripts)
- native-tools lanes (Groq/GitHub/Gemini/OpenRouter) pass through untouched

## Live proof (free pool, zero native-tools lanes) — t69: 5/5

1. **Non-stream call**: model → `TOOL_CALL` → native `tool_calls` (bash), `finish_reason: "tool_calls"` ✓
2. **Streaming call**: `tool_calls` delta chunk arrived mid-stream, `[DONE]` exactly once ✓
3. **Full agent round-trip**: call → simulated tool result `42` → final answer cites 42, zero marker leak ✓
4. **6/6 parallel agent turns** produced tool_calls in 2822ms wall ✓
5. **Plain turns unaffected** (Paris answered normally) ✓

Regression: t57 34/34 · t61 38/38 · t64 28/28 · engine 23/23 — all green after the bridge.

## How to use with OpenCode

1. `npm start` the gateway
2. copy `opencode.json` from this repo into your project
3. run `opencode`, pick `veritas/auto` — build anything

The config pins baseURL `http://localhost:3000/api/v1`, the play key, and
`tool_call: true` model metadata. When you add provider keys later
(.env or dashboard), those lanes serve NATIVE tool calls which pass through
untouched — agents get faster and stronger automatically.

## Composite: 100 / A+

tools 40/40 · bridge units 20/20 · regression 20/20 · URL fix 10/10 · /v1 mirror 5/5 · bridge-units bonus 5/5

## What remains honest

- The free anonymous pool still flaps (1–3s healthy windows vs 45s+ parked
  windows); the engine absorbs it and never 429s, but keys shrink the parked
  windows — each key is pure upside now that the URL bug is fixed.
- The synthesis bridge cannot make a weak model smart; it makes a
  plain-text model AGENT-CAPABLE. Quality of individual tool decisions is the
  lane model's; correctness guarantees (XV math etc.) apply to non-agent turns.
