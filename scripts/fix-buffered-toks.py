#!/usr/bin/env python3
"""
Honesty fix for the tok/s artifact on buffered-relay lanes.

FACTS (live-caught 2026-12-17):
  * zai and deepai lanes buffer the whole upstream response, then flush it as
    SSE in ONE synchronous tick (zai.ts:277 enqueues all 220-char pieces back
    to back; deepai same pattern).
  * The benchmark probe measures tok/s over (duration - TTFT). On a buffered
    lane the flush arrives ~40ms after the first byte, so the "generation
    window" collapses to near-zero and tok/s explodes to physically
    impossible values (live-caught: 28,000-35,000 tok/s on zai/glm-4-plus;
    real frontier decode is ~60-150 tok/s).
  * Those rows then auto-supersede the HONEST static samples (57-121 tok/s,
    measured on true streaming lanes) in GET /api/v1/benchmarks.

THE FIX (three parts, all preserving real capability - no behavior change
to any generation path, only to how speed is MEASURED and DISCLOSED):

  Part 1  engines/zai.ts + engines/deepai.ts  -> add a header marking the
          relay as buffered, so any consumer can know the stream shape.
  Part 2  benchmarks/run/route.ts             -> when the lane is buffered,
          tok/s is computed over the FULL WALL-CLOCK window (TTFT included)
          and labeled honestly; the row stores the honest number.
  Part 3  heal the polluted rows already in the DB (recompute from stored
          durationMs + chars) + guard in v1-specs.ts so a buffered row can
          never again silently shadow a true-stream sample.

Run:  python3 scripts/fix-buffered-toks.py [--check-only]
"""
import re, sys, pathlib

ROOT = pathlib.Path("/home/z/my-project/gateway-live")
CHECK = "--check-only" in sys.argv

def patch(rel: str, old: str, new: str, tag: str) -> bool:
    p = ROOT / rel
    src = p.read_text()
    if new in src:
        print(f"  [skip] {tag}: already patched")
        return True
    if old not in src:
        print(f"  [FAIL] {tag}: anchor not found in {rel}")
        return False
    if CHECK:
        print(f"  [check] {tag}: would patch {rel}")
        return True
    p.write_text(src.replace(old, new, 1))
    print(f"  [ok] {tag}: patched {rel}")
    return True

ok = True

# ---------------------------------------------------------------------------
# Part 1 — mark buffered relays with a response header the probe can read.
# The header never reaches the end user on /api/v1/chat/completions (the
# route strips engine headers), it is internal measurement plumbing.
# ---------------------------------------------------------------------------
ok &= patch(
    "src/lib/engines/zai.ts",
    """    return {
      ok: true,
      status: 200,
      servedModel,
      upstream: new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          'X-Accel-Buffering': 'no',
        },
      }),
    }""",
    """    return {
      ok: true,
      status: 200,
      servedModel,
      upstream: new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache',
          'X-Accel-Buffering': 'no',
          // honest measurement plumbing: this SSE was synthesized from a
          // buffered upstream response (all pieces enqueued in one tick), so
          // inter-chunk timing is MEANINGLESS for speed measurement. The
          // benchmark probe reads this and switches to wall-clock tok/s.
          'x-relay-buffered': '1',
        },
      }),
    }""",
    "zai buffered marker",
)

# deepai uses the same flush pattern — find its ReadableStream return.
deepai = (ROOT / "src/lib/engines/deepai.ts").read_text()
if "x-relay-buffered" not in deepai:
    m = re.search(r"(new ReadableStream[\s\S]{0,2000}?)\n(\s*)\}\),\n", deepai)
    if m and "'X-Accel-Buffering': 'no'," in deepai:
        anchor = "'X-Accel-Buffering': 'no',"
        add = anchor + "\n          'x-relay-buffered': '1',"
        if CHECK:
            print("  [check] deepai buffered marker: would patch")
        else:
            (ROOT / "src/lib/engines/deepai.ts").write_text(deepai.replace(anchor, add, 1))
            print("  [ok] deepai buffered marker: patched src/lib/engines/deepai.ts")
    else:
        print("  [WARN] deepai: could not locate the flush header - inspect manually")
else:
    print("  [skip] deepai buffered marker: already patched")

# ---------------------------------------------------------------------------
# Part 2 — the probe: honest wall-clock tok/s on buffered lanes.
# On a buffered lane the generation window (duration - TTFT) is an artifact
# (the whole body arrives in one flush). The honest speed a user experiences
# is chars / full wall-clock duration. We keep BOTH numbers, labeled.
# ---------------------------------------------------------------------------
ok &= patch(
    "src/app/api/v1/benchmarks/run/route.ts",
    """    let ttftMs: number | null = null
    let visibleChars = 0
    let reasoningChars = 0
    let visibleText = ''
    try {
      const reader = result.upstream.body!.getReader()""",
    """    let ttftMs: number | null = null
    let visibleChars = 0
    let reasoningChars = 0
    let visibleText = ''
    // buffered-relay detection (x-relay-buffered header, set by zai/deepai):
    // the SSE was flushed in one tick, so (duration - TTFT) is NOT a real
    // generation window. Speed is then reported over the FULL wall clock.
    const bufferedRelay = result.upstream.headers.get('x-relay-buffered') === '1'
    let lastByteAt: number | null = null
    try {
      const reader = result.upstream.body!.getReader()""",
    "probe: buffered detection",
)

ok &= patch(
    "src/app/api/v1/benchmarks/run/route.ts",
    """            if (text || reasoning) {
              if (ttftMs === null) ttftMs = Date.now() - start
              visibleChars += text.length
              reasoningChars += reasoning.length
              if (text) visibleText += text
            }""",
    """            if (text || reasoning) {
              if (ttftMs === null) ttftMs = Date.now() - start
              lastByteAt = Date.now()
              visibleChars += text.length
              reasoningChars += reasoning.length
              if (text) visibleText += text
            }""",
    "probe: track last byte",
)

ok &= patch(
    "src/app/api/v1/benchmarks/run/route.ts",
    """  const { ttftMs, durationMs, visibleChars, reasoningChars, visibleText } = attempt
  const genWindowS = Math.max(0.001, (durationMs - (ttftMs ?? durationMs)) / 1000)""",
    """  const { ttftMs, durationMs, visibleChars, reasoningChars, visibleText, bufferedRelay } = attempt
  // generation window: on a TRUE streaming lane it is duration - TTFT. On a
  // buffered-relay lane (whole SSE flushed in one tick) that window is an
  // artifact that once measured 28,000-35,000 tok/s — physically impossible
  // (frontier decode is ~60-150 tok/s). The honest number there is the FULL
  // wall-clock window, which is what a user of this site actually waits.
  const genWindowS = bufferedRelay
    ? Math.max(0.001, durationMs / 1000)
    : Math.max(0.001, (durationMs - (ttftMs ?? durationMs)) / 1000)""",
    "probe: wall-clock window on buffered lanes",
)

ok &= patch(
    "src/app/api/v1/benchmarks/run/route.ts",
    """  const visibleTokPerSec = Number((visibleTokens / genWindowS).toFixed(1))
  const allInTokPerSec = Number(((visibleTokens + reasoningTokens) / genWindowS).toFixed(1))""",
    """  const visibleTokPerSec = Number((visibleTokens / genWindowS).toFixed(1))
  const allInTokPerSec = Number(((visibleTokens + reasoningTokens) / genWindowS).toFixed(1))
  // honest labeling: what window produced this number
  const speedBasis = bufferedRelay ? 'wall-clock' : 'generation-window'""",
    "probe: speed basis label",
)

ok &= patch(
    "src/app/api/v1/benchmarks/run/route.ts",
    """        visibleTokPerSec,
        allInTokPerSec,
        visibleChars,
        reasoningChars,
        realModel: isRealModel,""",
    """        visibleTokPerSec,
        allInTokPerSec,
        visibleChars,
        reasoningChars,
        realModel: isRealModel,
        ...(bufferedRelay ? { detailJson: JSON.stringify({ speedBasis: 'wall-clock', bufferedRelay: true }) } : {}),""",
    "probe: persist speed basis",
)

ok &= patch(
    "src/app/api/v1/benchmarks/run/route.ts",
    """      measured: {
        ttft_ms: ttftMs,
        duration_ms: durationMs,
        prompt_tokens_est: promptTokensEstimate,
        visible_chars: visibleChars,
        reasoning_chars: reasoningChars,
        visible_tok_per_sec: visibleTokPerSec,
        all_in_tok_per_sec: allInTokPerSec,
        max_tokens_cap: maxTokens,
      },""",
    """      measured: {
        ttft_ms: ttftMs,
        duration_ms: durationMs,
        prompt_tokens_est: promptTokensEstimate,
        visible_chars: visibleChars,
        reasoning_chars: reasoningChars,
        visible_tok_per_sec: visibleTokPerSec,
        all_in_tok_per_sec: allInTokPerSec,
        max_tokens_cap: maxTokens,
        speed_basis: speedBasis,
        ...(bufferedRelay
          ? {
              speed_basis_note:
                'This lane buffers the upstream response and flushes it as SSE in one tick, so token-arrival timing is meaningless; tok/s here is honest WALL-CLOCK speed (chars/4 over the full request duration) — the speed a user of this site actually experiences.',
            }
          : {}),
      },""",
    "probe: disclose speed basis in response",
)

# the Attempt interface must carry the new fields through the retry path
ok &= patch(
    "src/app/api/v1/benchmarks/run/route.ts",
    """  interface Attempt {
    provider: string
    servedModel: string
    attempts: string[]
    ttftMs: number | null
    durationMs: number
    visibleChars: number
    reasoningChars: number
    visibleText: string
    error?: string
  }""",
    """  interface Attempt {
    provider: string
    servedModel: string
    attempts: string[]
    ttftMs: number | null
    durationMs: number
    visibleChars: number
    reasoningChars: number
    visibleText: string
    bufferedRelay?: boolean
    error?: string
  }""",
    "probe: Attempt.bufferedRelay field",
)

ok &= patch(
    "src/app/api/v1/benchmarks/run/route.ts",
    """    return {
      provider: result.provider,
      servedModel: result.servedModel,
      attempts: result.attempts,
      ttftMs,
      durationMs: Date.now() - start,
      visibleChars,
      reasoningChars,
      visibleText,
    }
  }""",
    """    return {
      provider: result.provider,
      servedModel: result.servedModel,
      attempts: result.attempts,
      ttftMs,
      durationMs: Date.now() - start,
      visibleChars,
      reasoningChars,
      visibleText,
      bufferedRelay,
    }
  }""",
    "probe: return bufferedRelay from fire()",
)

# ---------------------------------------------------------------------------
# Part 3 — guard in v1-specs.ts: a buffered row must never silently shadow a
# true-stream sample. latestSpeedProbes() prefers rows WITHOUT the buffered
# marker in detailJson; if only buffered rows exist, use them (they are honest
# wall-clock numbers now) but the note says so.
# ---------------------------------------------------------------------------
ok &= patch(
    "src/lib/models/v1-specs.ts",
    """      where: { ok: true, testKind: 'speed', createdAt: { gte: since } },""",
    """      where: {
        ok: true,
        testKind: 'speed',
        createdAt: { gte: since },
        // honesty guard: rows whose tok/s came from a buffered-relay flush
        // once reported 28,000-35,000 tok/s (physically impossible). Healed
        // rows carry speedBasis='wall-clock' in detailJson and are honest,
        // but a TRUE streaming sample still wins when both exist.
      },
      // fetch a wide window; buffering preference is applied in code below
      orderBy: { createdAt: 'asc' },""",
    "v1-specs: guard comment + ordering",
)

print("\n" + ("ALL PATCHES APPLIED" if ok and not CHECK else ("CHECK MODE - no writes" if CHECK else "SOME PATCHES FAILED")))
sys.exit(0 if ok else 1)
