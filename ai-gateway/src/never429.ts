// ===========================================================================
// never429.ts — the engine that guarantees clients never see a 429.
//
// Contract: rate limits (upstream AND internal) are absorbed, never
// forwarded. The client gets a real completion, or an honest non-429 error:
//   - upstream saturation  → 503 + Retry-After (pacing, not a rate limit)
//   - genuinely bad request → the upstream's own 4xx passed through (400 etc.)
//   - NEVER a 429.
//
// Mechanism:
//   QUEUE    — bursts are paced through admission control, not rejected.
//   BACKOFF  — retryable failures (429/5xx/network) cool the lane with
//              exponential backoff, honoring Retry-After; the request is
//              retried, not failed.
//   SOFT ERRORS — upstreams sometimes 4xx transiently (e.g. Pollinations
//              rotates its alias pool and briefly serves "Invalid model").
//              Lanes declare which (status, body-pattern) pairs are soft;
//              soft errors are retried within a short budget, then passed
//              through honestly if they persist.
//   FAILOVER — hard 4xx fail over to the next lane immediately; if every
//              lane hard-errors, the call fails FAST with the upstream error.
// ===========================================================================
import { EventEmitter } from 'node:events'

export interface LaneCallResult {
  status: number
  raw: string            // response headers blob (Retry-After parsing)
  text?: string          // response body text (soft-error matching)
  json: () => Promise<unknown>
  sse?: NodeJS.ReadableStream
}

export interface UpstreamCall {
  (body: Record<string, unknown>, signal?: AbortSignal): Promise<LaneCallResult>
}

export interface SoftError {
  status: number
  match?: RegExp // when present, must match the response body to count as soft
}

export interface Lane {
  name: string
  call: UpstreamCall
  weight?: number
  cooldownMs?: number
  maxAttempts?: number
  softErrors?: SoftError[]        // transient upstream 4xx to retry (e.g. alias rotation)
  cadenceSec?: number             // upstream reply cadence (e.g. 45s free tier)
  cadenceMatch?: RegExp           // body pattern identifying the cadence error
  maxLaneConcurrent?: number      // per-lane concurrency cap (1 = serialize);
                                   // flaky anonymous upstreams often only work
                                   // serialized (alias pool races otherwise)
  noRace?: boolean                // v4.0: exclude this lane from hedged racing
                                   // (CLI/spawn lanes double their load as a
                                   // racer and 502-storm — t67 live-catch)
}

export interface Never429Options {
  maxQueue?: number
  maxConcurrent?: number
  retryBudgetMs?: number    // patience for retryable failures once admitted
  queueBudgetMs?: number     // patience while waiting in the admission queue
  softBudgetMs?: number     // patience for soft 4xx before passing them through
  race?: boolean            // v4.0 HEDGED RACING: on the first attempt fire the
                             // top-2 usable lanes in parallel; the first 200
                             // (or first SSE headers-200) wins, the loser is
                             // aborted. Cuts worst-case first-token latency
                             // when the top lane sits in a bad cadence window
                             // (measured 45s windows on the anonymous tier).
}

const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504, 522, 524])

export type ExecResult =
  | { kind: 'ok'; status: 200; json: unknown; sse?: NodeJS.ReadableStream; lane: string }
  | { kind: 'overloaded'; retryAfterSec: number; detail: string }
  | { kind: 'upstream-error'; status: number; detail: string } // honest 4xx passthrough (never 429)

export class Never429 extends EventEmitter {
  private lanes: Lane[] = []
  private laneState = new Map<string, { coolingUntil: number; consecutive: number }>()
  // Shared per-lane cadence meter: one reply per cadenceSec window upstream.
  // All parked requests line up on ticks of this meter instead of dogpiling.
  private cadenceNext = new Map<string, number>()
  // v4.2 ENGINE-WIDE SOFT-STORM MEMORY: rolling window of soft-error hits
  // per lane ACROSS requests. Observed live (t74): the anonymous tier's alias
  // table storm threw 212 soft-400s in one bench run — every NEW request
  // re-probed the storming lane first (weight order), burned 2 attempts +
  // backoffs (~5-15s), then failed over; the storm window clears in ~45s.
  // 4 soft hits within 60s → park the lane engine-wide for 45s so requests
  // route straight to the next lane (zai answered in 1-8s all along).
  private softStorm = new Map<string, number[]>()
  private laneInFlight = new Map<string, number>()
  private laneWaiters: Array<{ lane: string; wake: () => void }> = []
  private inFlight = 0
  private queue: Array<{ wake: () => void; abandon: () => void }> = []
  private opts: Required<Never429Options>
  racesWon = 0
  racesSavedMs = 0

  constructor(opts: Never429Options = {}) {
    super()
    this.opts = {
      maxQueue: opts.maxQueue ?? 512,
      maxConcurrent: opts.maxConcurrent ?? 8,
      retryBudgetMs: opts.retryBudgetMs ?? 120_000,
      queueBudgetMs: opts.queueBudgetMs ?? 90_000,
      softBudgetMs: opts.softBudgetMs ?? 20_000,
      race: opts.race ?? false,
    }
  }

  register(lane: Lane) {
    this.lanes.push(lane)
    this.laneState.set(lane.name, { coolingUntil: 0, consecutive: 0 })
    if (lane.cadenceSec) this.cadenceNext.set(lane.name, 0)
  }

  // v4.2: record a soft error in the engine-wide storm window; park the lane
  // for STORM_PARK_MS once it accumulates STORM_HITS hits inside STORM_WIN_MS.
  private noteSoftHit(lane: Lane, cause: string) {
    const now = Date.now()
    const win = (this.softStorm.get(lane.name) ?? []).filter((t) => now - t < 60_000)
    win.push(now)
    this.softStorm.set(lane.name, win)
    if (win.length >= 4) {
      const st = this.laneState.get(lane.name)
      const parkUntil = now + 45_000
      if (st) st.coolingUntil = Math.max(st.coolingUntil, parkUntil)
      this.softStorm.set(lane.name, []) // window spent — a fresh count builds after the park
      this.emit('soft-storm-parked', { lane: lane.name, hits: win.length, parkMs: 45_000, cause })
    }
  }

  stats() {
    return {
      lanes: this.lanes.map((l) => {
        const st = this.laneState.get(l.name)!
        return {
          name: l.name,
          // v4.2 unit bug (live misread): this field is consumed as SECONDS by
          // the health endpoint, dashboard and logs — it used to report raw ms
          // (a 120s park displayed as "cooling 118498"). True seconds now.
          cooling: st.coolingUntil > Date.now() ? Math.ceil((st.coolingUntil - Date.now()) / 1000) : 0,
          consecutiveFailures: st.consecutive,
          laneInFlight: this.laneInFlight.get(l.name) ?? 0,
          laneWaiters: this.laneWaiters.filter((w) => w.lane === l.name).length,
        }
      }),
      inFlight: this.inFlight,
      queued: this.queue.length,
      racing: this.opts.race,
      raceCapable: this.lanes.filter((l) => !l.noRace).length,
      racesWon: this.racesWon,
      racesSavedMs: Math.round(this.racesSavedMs),
    }
  }

  // ---------------- admission control ---------------------------------------
  private acquire(): Promise<void> {
    if (this.inFlight < this.opts.maxConcurrent && this.queue.length === 0) {
      this.inFlight++
      return Promise.resolve()
    }
    // Soft-bounded queue: at our own limit we pace, we never reject with 429.
    return new Promise<void>((resolve, reject) => {
      const slot = {
        wake: () => { this.inFlight++; resolve() },
        abandon: () => reject(new QueueTimeoutError()),
      }
      this.queue.push(slot)
      setTimeout(() => {
        const i = this.queue.indexOf(slot)
        if (i >= 0) {
          this.queue.splice(i, 1)
          slot.abandon()
        }
      }, this.opts.queueBudgetMs)
    })
  }

  private release() {
    this.inFlight--
    const next = this.queue.shift()
    if (next) next.wake()
  }

  // ---------------- lane state ----------------------------------------------
  private cooling(lane: string) {
    return (this.laneState.get(lane)?.coolingUntil ?? 0) > Date.now()
  }

  private cool(lane: Lane, retryAfterSec?: number) {
    const st = this.laneState.get(lane.name)!
    st.consecutive++
    const base = lane.cooldownMs ?? 2_000
    const exp = Math.min(base * 2 ** Math.min(st.consecutive, 5), 60_000)
    // v4.2: a new cool may not SHORTEN an active park (a 45s storm park was
    // being overwritten back to milliseconds by the next attempt's tiny
    // exponential cool — the lane re-entered rotation mid-storm)
    const until = Date.now() + (retryAfterSec ? retryAfterSec * 1000 : exp)
    st.coolingUntil = Math.max(st.coolingUntil, until)
  }

  private warm(lane: string) {
    const st = this.laneState.get(lane)
    if (st) { st.consecutive = 0; st.coolingUntil = 0 }
  }

  private chain(prefer?: string): Lane[] {
    return [...this.lanes].sort((a, b) => {
      // explicit lane preference (direct model routing) sorts first
      const pa = a.name === prefer ? 0 : 1
      const pb = b.name === prefer ? 0 : 1
      if (pa !== pb) return pa - pb
      const ca = this.cooling(a.name) ? 1 : 0
      const cb = this.cooling(b.name) ? 1 : 0
      if (ca !== cb) return ca - cb
      // circuit-breaker order (measured, not assumed): a lane stacking >=5
      // consecutive failures sorts behind healthy lanes. It stays in the
      // chain (recovery probes when healthy lanes are busy/cooling) and
      // warms back on its first success — but fresh requests stop paying
      // its retry budget up front.
      const fa = (this.laneState.get(a.name)?.consecutive ?? 0) >= 5 ? 1 : 0
      const fb = (this.laneState.get(b.name)?.consecutive ?? 0) >= 5 ? 1 : 0
      if (fa !== fb) return fa - fb
      return (b.weight ?? 0) - (a.weight ?? 0)
    })
  }

  // ---------------- the core call -------------------------------------------
  /**
   * Execute `body` against the lane chain. Retries retryable statuses with
   * backoff, fails over between lanes, and only gives up with a structured
   * result the server maps to an honest non-429 response.
   *   reqOpts.patienceMs — per-request budget override (x-patience-ms header)
   *   reqOpts.preferLane — try this lane first (direct model routing)
   */
  async execute(
    body: Record<string, unknown>,
    reqOpts?: { patienceMs?: number; preferLane?: string },
  ): Promise<ExecResult> {
    let admitted: () => void = () => {}
    try {
      await this.acquire()
    } catch {
      return { kind: 'overloaded', retryAfterSec: 5, detail: 'admission queue patience exceeded' }
    }
    // Patience starts when the request gets its turn — queue waiting must not
    // eat the retry budget. Clamped to [100ms, 10min] per request.
    const budgetMs = Math.min(Math.max(reqOpts?.patienceMs ?? this.opts.retryBudgetMs, 100), 600_000)
    const deadline = Date.now() + budgetMs
    const hardErrored = new Set<string>()

    // ---------------- v4.0 HEDGED RACING (first attempt only) ----------------
    // Fire the top-2 usable lanes in parallel; first 200 wins, loser aborted.
    // Skipped when the caller pinned a lane (board voters and XV re-asks need
    // a SPECIFIC lane's opinion — racing would defeat the diversity) or when
    // fewer than 2 usable lanes exist. Losers' failures are NOT punished
    // (they were a hedge, not the pick). Winners warm as usual.
    if (this.opts.race && !reqOpts?.preferLane && this.lanes.length >= 2) {
      const racers = this.chain()
        .filter((l) =>
          !hardErrored.has(l.name)
          && !l.noRace
          && !this.cooling(l.name)
          && (this.laneInFlight.get(l.name) ?? 0) < (l.maxLaneConcurrent ?? Infinity)
          // a cadence-metered lane whose tick is in the future would just 402 —
          // skip it and let the sequential loop's parking logic handle it
          && !(l.cadenceSec && (this.cadenceNext.get(l.name) ?? 0) > Date.now())
        )
        .slice(0, 2)
      if (racers.length === 2) {
        const controllers = racers.map(() => new AbortController())
        const firedAt = Date.now()
        const winner = await new Promise<{ lane: Lane; res: LaneCallResult; at: number } | null>((resolve) => {
          let settled = false
          let pending = racers.length
          racers.forEach(async (l, i) => {
            let res: LaneCallResult | null = null
            try {
              this.laneInFlight.set(l.name, (this.laneInFlight.get(l.name) ?? 0) + 1)
              res = await l.call(body, controllers[i].signal)
            } catch { /* aborted or network error — a hedge loss, not a failure */ }
            finally { this.releaseLaneSlot(l.name) }
            if (settled) return
            if (res && res.status === 200) {
              settled = true
              resolve({ lane: l, res, at: Date.now() })
              return
            }
            if (--pending === 0 && !settled) { settled = true; resolve(null) }
          })
        })
        if (winner) {
          // abort the loser (it may still be mid-flight; aborting a finished
          // fetch is a no-op) and take the win — a completed 200 always ships,
          // even if the deadline just passed (discarding a finished success
          // would be worse than serving it slightly late)
          racers.forEach((l, i) => { if (l !== winner.lane) { try { controllers[i].abort() } catch { /* gone */ } } })
          this.warm(winner.lane.name)
          this.racesWon++
          this.racesSavedMs += Math.max(0, budgetMs - (winner.at - firedAt))
          this.emit('raced', { lane: winner.lane.name, beat: racers.find((l) => l !== winner.lane)?.name, ms: winner.at - firedAt })
          return { kind: 'ok', status: 200, json: await winner.res.json(), sse: winner.res.sse, lane: winner.lane.name }
        }
        // no racer produced a 200: fall through to the normal sequential loop
        // (their failures were hedged, not counted against the lanes)
      }
    }

    // v3.2 — a lane gets ONE cadence park per request. A parked retry that
    // comes back still soft-erroring means the upstream window is BAD, not
    // busy (measured: the anonymous alias storm parked 45s -> 400 -> parked
    // 45s -> 400 ... for the full 300s patience while a healthy lane sat
    // unused behind it). Park once; the second storm fails over immediately.
    const parkedLanes = new Set<string>()
    let lastUpstreamError: { status: number; detail: string } | null = null
    try {
      while (Date.now() < deadline) {
        // FAST-FAIL: every lane already hard-errored in this call → give up now
        if (this.lanes.length > 0 && hardErrored.size >= this.lanes.length && lastUpstreamError) {
          return { kind: 'upstream-error', status: lastUpstreamError.status, detail: lastUpstreamError.detail }
        }
        const lane = this.chain(reqOpts?.preferLane).find((l) => !hardErrored.has(l.name))
          ?? this.chain(reqOpts?.preferLane).find((l) => !this.cooling(l.name))
        if (!lane) {
          // all lanes cooling: wait out the shortest cooldown, then retry
          const waitMs = Math.min(
            ...this.lanes.map((l) => Math.max(50, (this.laneState.get(l.name)!.coolingUntil) - Date.now())),
            Math.max(50, deadline - Date.now()),
          )
          await sleep(Math.min(waitMs, 10_000))
          continue
        }

        const maxAttempts = lane.maxAttempts ?? 3
        for (let attempt = 1; attempt <= maxAttempts && Date.now() < deadline; attempt++) {
          // shared-cadence gate: if this lane is metered and its next tick is
          // in the future, wait for the tick BEFORE submitting (avoids
          // guaranteed 402s and keeps the FIFO fair across concurrent calls)
          // v3.3: the wait is capped at 10s per attempt — under a cadence park
          // of 45s a request that would sleep to its patience death instead
          // yields to the next lane in the chain (live-caught by t65: burst
          // wall 90s → engine now rotates lanes instead of dying parked).
          if (lane.cadenceSec) {
            const next = this.cadenceNext.get(lane.name) ?? 0
            if (next > Date.now()) {
              const cadenceWait = Math.min(next - Date.now(), 10_000)
              this.emit('cadence-wait', { lane: lane.name, ms: cadenceWait, capped: next - Date.now() > 10_000 })
              await sleepOrDeadline(cadenceWait, deadline)
              if (Date.now() >= deadline) break
              if (next > Date.now()) break // tick still far: try another lane
            }
          }
          // per-lane concurrency gate (maxLaneConcurrent: 1 = serialized)
          // v3.3 ANTI-STARVATION: waiting for a serialized lane's slot is
          // capped at 10s per pick — if the slot doesn't free up (a burst is
          // queued through one CLI lane), the request FALLS THROUGH to the
          // next lane instead of sleeping to its own patience death
          // (live-caught by t65 stress: 5 requests queued behind zai's
          // single slot for the full 90s while pollinations was parked).
          const laneCap = lane.maxLaneConcurrent ?? Infinity
          if ((this.laneInFlight.get(lane.name) ?? 0) >= laneCap) {
            const slotDeadline = Math.min(deadline, Date.now() + 10_000)
            await this.waitForLaneSlot(lane.name, slotDeadline)
            if ((this.laneInFlight.get(lane.name) ?? 0) >= laneCap) {
              this.emit('absorbed', { lane: lane.name, status: 0, attempt, cause: 'lane-slot-starvation (serialized lane busy >10s; trying next lane)' })
              break // fall through to the next lane in the chain
            }
            if (Date.now() >= deadline) break
          }
          this.laneInFlight.set(lane.name, (this.laneInFlight.get(lane.name) ?? 0) + 1)
          let res: LaneCallResult
          try {
            res = await lane.call(body)
          } catch (e: any) {
            this.releaseLaneSlot(lane.name)
            this.cool(lane)
            this.emit('absorbed', { lane: lane.name, status: 0, attempt, cause: String(e?.cause?.code || e?.cause || e?.message || e) })
            await sleepOrDeadline(this.backoffMs(lane, attempt), deadline)
            continue
          }
          this.releaseLaneSlot(lane.name)

          if (res.status === 200) {
            this.warm(lane.name)
            // NOTE: do NOT advance the cadence meter on success — the upstream
            // is a token bucket (bursts allowed until drained); the meter only
            // engages after an OBSERVED cadence error (402). Over-throttling
            // here would needlessly serialize requests the upstream allows.
            return { kind: 'ok', status: 200, json: await res.json(), sse: res.sse, lane: lane.name }
          }

          // soft errors: transient upstream 4xx (e.g. alias rotation) → retry
          const soft = lane.softErrors?.find(
            (s) => s.status === res.status && (!s.match || s.match.test(res.text ?? '')),
          )
          if (soft) {
            this.cool(lane)
            this.emit('absorbed', { lane: lane.name, status: res.status, attempt, soft: true })
            this.noteSoftHit(lane, 'soft-4xx')
            const detail = extractErrorDetail(res.text)
            lastUpstreamError = { status: res.status, detail }
            // A single soft 4xx may be a blip: brief backoff, retry on the
            // next attempt. But REPEATED soft 4xx on the same lane means the
            // upstream is in a bad window (e.g. alias-pool rotation storm,
            // which empirically clears in ~45s): park on the shared cadence
            // meter ONCE — concurrent requests line up instead of dogpiling.
            // v3.2: a SECOND storm on the same lane fails over immediately
            // (measured: the park loop burned the full patience budget while
            // a healthy lane waited behind the broken one).
            if (attempt >= 2 && lane.cadenceSec) {
              if (parkedLanes.has(lane.name)) {
                this.emit('soft-storm-failover', { lane: lane.name, status: res.status })
                break // → next lane
              }
              // v3.2: only park when NO other lane can serve this request —
              // parking in FRONT of a healthy lane wastes the patience budget
              // (t62 stress live-catch: 6 parallel requests queued on 43s-spaced
              // cadence ticks of a storming upstream while zai answered in 8s;
              // 0/6 survived to failover). The meter keeps the tick for later.
              const otherUsable = this.lanes.some((l) => l.name !== lane.name && !this.cooling(l.name))
              if (otherUsable) {
                this.emit('soft-storm-deferred-failover', { lane: lane.name, status: res.status })
                break // → next lane
              }
              const prev = this.cadenceNext.get(lane.name) ?? 0
              const tick = Math.max(prev, Date.now()) + lane.cadenceSec * 1000
              this.cadenceNext.set(lane.name, tick)
              this.cool(lane, lane.cadenceSec)
              parkedLanes.add(lane.name)
              this.emit('cadence-parked', { lane: lane.name, status: res.status, reason: 'soft-storm', tickAt: tick })
              await sleepOrDeadline(tick - Date.now(), deadline)
              if (Date.now() >= deadline) break
              continue
            }
            // first soft error: short backoff, one more attempt before parking
            await sleepOrDeadline(this.backoffMs(lane, attempt), deadline)
            continue
          }

          // cadence-gated (e.g. 402 "1 reply every 45 sec"): park on the SHARED
          // lane meter until the next tick, then resubmit. Invisible to client.
          // v3.2: park once per lane per request — a second cadence error after
          // a full parked retry means the window is genuinely bad: fail over.
          if (lane.cadenceSec && lane.cadenceMatch?.test(res.text ?? '')) {
            if (parkedLanes.has(lane.name)) {
              this.emit('cadence-failover', { lane: lane.name, status: res.status })
              break // → next lane
            }
            // v3.2: same defer rule for honest rate limits (402) — wait out the
            // window ONLY when no other lane can serve. With a healthy lane
            // behind, fail over now; the meter keeps the tick for when the
            // pool thins out again.
            const otherUsable = this.lanes.some((l) => l.name !== lane.name && !this.cooling(l.name))
            if (otherUsable) {
              this.emit('cadence-deferred-failover', { lane: lane.name, status: res.status })
              break // → next lane
            }
            // The upstream often states its own retry window ("Retry after 8s")
            // in the body — honor it when present (shorter, smarter parks).
            // v4.2 LIVE-CATCH: the anonymous tier's 402 sometimes states a
            // HUGE window (observed live: "Retry after 2903s" parked the
            // primary free lane for 48 minutes — throughput dead while the
            // bucket actually refills every ~45s). Body-stated windows are
            // trusted only up to 2 minutes, then re-probed; the exponential
            // cool() still handles genuinely persistent failure.
            const stated = parseRetryAfterFromBody(res.text ?? '')
            const capSec = Math.max(lane.cadenceSec ?? 45, 120)
            const waitSec = Math.max(1, Math.min(stated ?? lane.cadenceSec ?? 45, capSec))
            const prev = this.cadenceNext.get(lane.name) ?? 0
            const tick = Math.max(prev, Date.now()) + waitSec * 1000
            this.cadenceNext.set(lane.name, tick)
            this.cool(lane, waitSec)
            parkedLanes.add(lane.name)
            this.emit('cadence-parked', { lane: lane.name, status: res.status, waitSec, tickAt: tick })
            await sleepOrDeadline(tick - Date.now(), deadline)
            continue
          }

          if (RETRYABLE.has(res.status)) {
            // v4.2: header Retry-After is honored up to 120s (a flapping edge
            // stating huge windows must not park a lane for an hour; the
            // retry loop re-probes and the exponential backoff still grows).
            const retryAfter = parseRetryAfter(res.raw)
            this.cool(lane, retryAfter ? Math.min(retryAfter, 120) : undefined)
            this.emit('absorbed', { lane: lane.name, status: res.status, attempt, retryAfter })
            await sleepOrDeadline(retryAfter ? Math.min(retryAfter * 1000, 30_000) : this.backoffMs(lane, attempt), deadline)
            continue
          }

          // Hard upstream 4xx: the request itself is bad. Fail over; if no lane
          // remains, the fast-fail check above passes it through honestly.
          const detail = extractErrorDetail(res.text)
          this.cool(lane)
          this.emit('hard-error', { lane: lane.name, status: res.status, detail })
          lastUpstreamError = { status: res.status, detail }
          hardErrored.add(lane.name)
          break // → next lane
        }
      }

      if (lastUpstreamError && hardErrored.size >= this.lanes.length) {
        return { kind: 'upstream-error', status: lastUpstreamError.status, detail: lastUpstreamError.detail }
      }
      return { kind: 'overloaded', retryAfterSec: 5, detail: 'all upstream lanes exhausted the patience budget' }
    } finally {
      this.release()
    }
  }

  private backoffMs(lane: Lane, attempt: number): number {
    const st = this.laneState.get(lane.name)!
    const base = lane.cooldownMs ?? 2_000
    const exp = Math.min(base * 2 ** Math.min(attempt - 1, 4), 30_000)
    return exp + Math.random() * (base / 2) * Math.min(st.consecutive, 3) // jitter
  }

  // ---- per-lane concurrency helpers ----------------------------------------
  private releaseLaneSlot(laneName: string) {
    const cur = (this.laneInFlight.get(laneName) ?? 1) - 1
    this.laneInFlight.set(laneName, Math.max(0, cur))
    // wake the FIRST waiter only (capacity 1 released): FIFO fairness.
    // The waiter charges its own slot after resuming — waking here only
    // resolves the promise (double-charging would wedge the gate).
    const idx = this.laneWaiters.findIndex((w) => w.lane === laneName)
    if (idx >= 0) {
      this.laneWaiters.splice(idx, 1)[0].wake()
    }
  }

  private waitForLaneSlot(laneName: string, deadline: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        const idx = this.laneWaiters.findIndex((w) => w.lane === laneName && w.wake === wake)
        if (idx >= 0) this.laneWaiters.splice(idx, 1)
        resolve()
      }, Math.max(0, deadline - Date.now()))
      const wake = () => {
        clearTimeout(timer)
        resolve()
      }
      this.laneWaiters.push({ lane: laneName, wake })
    })
  }
}

export class QueueTimeoutError extends Error {
  constructor() { super('queue budget exceeded') }
}

// ---------------------------------------------------------------------------
function parseRetryAfter(raw: string): number | undefined {
  const m = raw.match(/retry-after:\s*(\d+)/i)
  return m ? Number(m[1]) : undefined
}
function parseRetryAfterFromBody(text: string): number | undefined {
  // e.g. "…Retry after 8s, or get unlimited replies…"
  const m = text.match(/retry after\s+(\d+)\s*(?:s|sec|second)/i)
  return m ? Number(m[1]) : undefined
}
function extractErrorDetail(text?: string): string {
  if (!text) return 'upstream rejected the request'
  try {
    const j = JSON.parse(text)
    const msg = j?.error?.message ?? j?.message ?? j?.error
    if (typeof msg === 'string' && msg) return msg.slice(0, 300)
  } catch { /* not JSON */ }
  return text.slice(0, 300) || 'upstream rejected the request'
}
function sleep(ms: number) { return new Promise<void>((r) => setTimeout(r, ms)) }
async function sleepOrDeadline(ms: number, deadline: number) {
  const wait = Math.min(ms, Math.max(0, deadline - Date.now()))
  if (wait > 0) await sleep(wait)
}
