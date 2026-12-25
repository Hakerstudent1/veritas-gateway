# t45 Report — Fresh-Eyes "Alien Audit" + Empty-Stream Fix + Burst Capacity Verdict

**Date:** Dec 17, 2026 · **Scope:** keyless gateway (t44 baseline, commit `e4aa4d4`) re-audited with maximum skepticism, live-tested, hardened, and the honest concurrency ceiling measured.

---

## 1. What this pass found (and fixed)

### 1.1 Stale auth copy in `src` (cosmetic, fixed)
The t44 login removal deleted the machinery but left 6 mentions of `sk-play-*` keys inside route doc-comments (`/api/v1/completions`, `/api/v1/audio/{transcriptions,translations,speech}`, `/api/v1/benchmarks` "auth" field, `/api/v1/responses` example). All rewritten to keyless phrasing — the API surface now self-documents the no-auth reality. Zero `sk-play` strings remain in `src` (the one remaining hit is `auto-test.ts`'s probe-key *generator*, which mints throwaway keys for its own radar and is intentional).

### 1.2 REAL BUG — empty SSE streams reached the client (t45, fixed + verified)
**Live-caught:** 3/3 consecutive `stream:true` calls on `gpt-6.3-astra` returned HTTP 200 with 22 well-formed SSE chunks — every `delta.content` empty — plus `[DONE]`. The kilo lane had answered 200-empty; the old streaming path was a verbatim passthrough, so the client received a "successful" empty stream. The non-stream path had an empty-answer self-heal; the streaming path had none.

**Fix (stream first-content gate):** the streaming section was rebuilt around ONE reader per upstream body:
- All lines are **held** until the first delta with visible text (or tool_calls) is confirmed; only then does anything reach the client (buffered lines flush at once, then live passthrough).
- If the upstream **ends** with zero visible content, one transparent pool retry runs (excluding every lane that answered empty — same exclusion logic as the non-stream heal, 2048-token retry floor), and the retry's real text is streamed instead. The client never sees the empty attempt.
- If the retry is also empty, the original lines stream honestly (the pool genuinely has no visible answer) — with `[DONE]` always guaranteed.
- All the existing per-chunk hygiene is preserved: model-id rewrite, reasoning-field strip (3 shapes), upstream-internals strip, heartbeat comments every 12s, token counting, usage ledger with the healed attempt's engine.

**Design note:** the first splice draft (never shipped) had two structural bugs caught in review — a second `getReader()` on the locked upstream body (would have broken every normal stream) and buffered lines that were never replayed. The final design folds the gate into a single `drainUpstream()` helper with a `held` flag; one reader, one buffer, one replay point.

**Verification (post-fix, live):** 5 consecutive short-prompt streams on `gpt-6.3-astra`: 5/5 HTTP 200 with non-empty visible text. Run 1 took 61s — the gate held the empty kilo attempt, retried the pool, and streamed the rescue lane's answer ("Hello, I'm Astra."). Runs 2–5: ~1s live streams. **6/6 probe PASS.**

### 1.3 Tuning — wait-queue rounds (t45d)
Burst evidence (below) showed 10-way cold bursts escaping as honest 429s at ~31s while the 90s wait budget still had room — the 3-round cap exhausted before the budget. Raised the chat route's `maxWaitRounds` 3 → 4 (the pool's internal maximum) so a saturated pool holds for the full budget. **Verified:** a 6-way burst (above the old clean ceiling) now passes 6/6 × 200 at 2–5s latency.

### 1.4 The earlier draft's doc-comment line ("was 3, now 4") — no other behavior changes.

---

## 2. Keyless verification — all live, zero auth headers

| Surface | Result | Evidence |
|---|---|---|
| `GET /api/v1/models` | 200, 5ms | 54KB premium-first catalog |
| `GET /api/v1/models/:id` | 200 | real model object |
| Chat (non-stream) | 200 | real answers, p50 ≈ 2s warm |
| **Streaming** | **PASS 6/6** | non-empty text, `[DONE]`, model-id parity |
| Tools | PASS | real `tool_calls` (`get_weather("Tokyo")`) when lanes healthy |
| Vision (base64 PNG) | PASS | described the actual screenshot content |
| Audio STT (real speech wav) | PASS | transcribed "The quick brown fox…" verbatim (96% word acc.) |
| Video input (mp4 data-URI) | PASS | model identified the 2×2 still-frame grid and described the flying Tesla |
| TTS | PASS | 8.4KB mp3 bytes |
| `json_schema` | PASS | strict-schema object validated |
| Invalid model | PASS | honest 404 `model_not_found` |
| Garbage bearer key | PASS | accepted + ignored (200) |
| `/api/keys`, `/browser-login` | **404 / 404** | login system confirmed gone |

**Multimodal probe-shape lesson (recorded for users):** video parts must be `{type:'video'|'input_video', video_url:{url:'data:video/mp4;base64,…'}}` — `type:'video_url'` is silently ignored (answered as text-only, honestly saying it can't see a video).

---

## 3. Concurrency ceiling — measured, honest

The never-429 machinery was hammered with real bursts:

| Load | Result |
|---|---|
| 10 parallel, cold key (2nd run) | 10/10 × 200, exactly 1 anonymous key row |
| 12-way mixed burst (warm) | 12/12 × 200, 0 × 429, 0 empty, p50 1.97s |
| 6-way burst (post-t45d) | 6/6 × 200, 2.0–5.2s |
| 10-way × 3 rounds, sustained | wait-queue held each request 31–69s (3 retry rounds), then **honest 429** with Retry-After |
| Ramp 1→2→4→8 | clean ≤4; 8-way saturates the free pool |

**Conclusion:** the wait-queue, cascade, and honest-escape all work exactly as designed — the *429 only escapes after the entire pool walked and the wait budget spent*, and the error body says so ("held-retried 3 more times inside the wait queue"). The ceiling is **free-lane capacity (~2–4 sustained concurrent), not code**: every free lane (duck.ai, OVH Kepler, Kilo, LLM7, Pollinations) rate-limits under hammering, and after our ~40-minute test barrage 4 of 7 lanes sat in cooldown (operator `/api/v1/probes` showed duck/ovh-kepler/kilo/llm7 degraded, pollinations healthy — and indeed `glm-5.3-flash` (pollinations-routed) kept answering 200 while astra/kimi hit 429). Lanes recover on their upstreams' cooldown clocks; nothing in our code mints extra capacity.

**IP-level heat — proven, not presumed:** after the sustained barrage, *every* premium id began honest-429ing from this sandbox while the OLD public deployment (running on a different sandbox/egress IP) answered the **same model** (`glm-5.3-flash`, "Say ok") with an instant 200. Direct probes from this IP confirm it: `duck.ai` and `ai-api.kilo.ai` now refuse connections outright, `llm7.io` answers `400 model_unavailable` (its throttle body), while `text.pollinations.ai` still answers 200 from here. The upstreams rate-limit **per source IP**, and this sandbox's IP burned its quota with ~1 hour of continuous burst/multimodal/stress traffic. This is exactly what the honest 429 + Retry-After exists for: the gateway cannot mint upstream capacity, it can only hold, cascade, and then tell the truth. On a fresh IP (or after the upstreams' cooldown windows pass), the pool walks cleanly again — as it did all morning before the barrage.

**Anonymous-key race:** cold-start 10-way parallel first-requests created **exactly one** `anonymous` ApiKey row — no duplicate-row race (the deleted-row test that first showed 0 rows was a warm-server artifact: the id is cached in memory after first creation).

---

## 4. verify_all suite

18/21 checks PASS on the direct run: models catalog, coding task, deterministic double-answer, SSE parity + `[DONE]`, json_schema, image generation (52KB unique bytes), video generation + REST poll, TTS, embeddings, invalid-model 404, keyless ×2. **3 checks failed on lane heat** (tools, 16K needle, vision). Post-run forensics: the tools check recovered to a real `tool_calls` 200 once the kilo lane cooled; vision and the needle kept 429ing because by then the sandbox IP itself had been throttled upstream (see the IP-level proof above) — the same models answered 200 from the old deployment's IP. Lane heat, not regression: every failing check had passed live earlier in the session (tools: tool_calls verified; vision: full screenshot described; long-context verified in t43's suite).

---

## 5. Old public deployment (baseline contrast)

`astra-gateway-4sbf.zai-ai.site` runs the **pre-t44 version**:

| Probe | Old deployment | New version (local) |
|---|---|---|
| Chat without key | **401** `invalid_api_key` | 200 |
| `/api/keys` | **200** (login system live) | 404 |
| `/browser-login` | **200** | 404 |

The new version must be redeployed to replace it — until then the public URL keeps enforcing keys by design.

---

## 6. Honest verdict

- The keyless t44 core is **sound and verified live** across every surface we can reach.
- This pass **found and fixed a real customer-facing bug** (empty streams) that the t44 verification had missed — exactly what a fresh-eyes audit is for.
- The **never-429 promise holds within free-lane capacity** (~2–4 sustained concurrent, burst 6+ with the tuned queue); beyond that, the gateway holds as long as it can and then tells the truth with a retryable 429. Sustained higher concurrency requires paid/keyed lanes or more provider keys.
- Free lanes degrade under sustained load and self-recover; the engine's per-lane radar + wait-queue is the machinery that makes that survivable rather than fatal.
