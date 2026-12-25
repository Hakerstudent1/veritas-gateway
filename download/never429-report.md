# Never-429 Gateway — Build Report (v3: auth + multi-lane)

Date: 2026-12-16 · Repo: `~/my-project/ai-gateway`

## New in v3 (this build)

1. **Login/signup with per-user keys** (`src/auth.ts`)
   - scrypt password hashing, server-side sessions (30-day tokens)
   - every signup instantly gets an `sk-agw-…` API key (shown once, stored sha256-hashed)
   - key manager: create/revoke; the operator `sk-play-…` key remains unlimited
   - zero external dependencies — Node's built-in `node:sqlite` for storage
2. **Dashboard** at the gateway root (`GET /`) — responsive login/signup, key manager, live lane health (5s refresh), free-key lane adding
3. **Free upstream key auto-discovery** (`src/lanes.ts`) — paste a key, it becomes a lane:
   - `gsk_…` Groq (best free tier, weight 50) · `ghp_…`/`github_pat_…` GitHub Models (40) · `AIza…` Gemini (40) · `sk-or-v1-…` OpenRouter free models (35) · opaque tokens → Pollinations (30)
   - **live-probe before registration**: invalid keys are rejected (verified: fake Groq key → `key rejected by groq: probe got HTTP 403`) so a dead key never poisons the failover chain
   - env vars also work: `GROQ_API_KEY`, `GITHUB_TOKEN`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, `POLLINATIONS_TOKEN`
4. **Engine upgrades** — per-request patience (`x-patience-ms` header), preferred-lane routing for direct model ids, 402-body "Retry after 8s" parsing for shorter cadence parks

## The never-429 contract

A client only ever sees: `200` (limits absorbed internally), `400` (upstream genuinely rejected the request itself), or `503 + Retry-After` (every lane saturated past patience). **Never 429, never 402.** The engine: admission queue → exponential backoff (honors Retry-After) → lane failover → cadence metering with shared per-lane parking → per-lane serialization.

## Proof (all green this session)

- **Engine unit: 18/18** — 429/5xx storms absorbed, dead-lane failover, hard-400 failover, full outage → 503-shape, 30-burst → 30/30, cadence parking, serialized no-deadlock/no-starvation
- **Auth + lanes E2E: 16/16** — signup→key→chat 200, dup/weak rejected, wrong password 401, revoke works, play key works, dashboard served, fake key rejected by live probe, garbage key rejected
- **Live contract scan: PASS** — statuses observed at the gateway boundary: `[200, 400, 503]`. A single request absorbed a real upstream 429 (returned 200 in 10s); a 5-burst resolved as in-contract 503s under the anonymous lane's thin quota; no-auth → 401; unknown model → 400. During v3 testing one 402 leak was found (cadence config dropped in the server rewrite), fixed, and re-verified.

## Does login/signup add "real model power"?

No — and any gateway claiming otherwise is lying. Auth adds **tenancy** (per-user revocable keys), not intelligence; the same upstreams serve the same models. The real power move is the **lane registry**: every user can paste their own free keys, and each working key becomes another lane the engine load-balances and fails over across. Five users × one free Groq key each = five lanes = ~5× real throughput and near-zero 503s. That is the closest thing to "no limits" that free tiers physically allow.

## Which free API keys to get (recommended order)

1. **Groq** — console.groq.com — most generous free tier, fast, tools-capable. Get this first.
2. **GitHub Models** — free with any GitHub account (Settings → Developer settings → PAT)
3. **Google Gemini** — aistudio.google.com — free tier with good limits
4. **OpenRouter** — openrouter.ai — many `:free` models behind one key
5. **Pollinations token** — enter.pollinations.ai — removes the anonymous 45s window

## Honest limits

"Absolutely no limits and absolutely free" does not physically exist. What this gateway guarantees: **zero rate-limit errors reach your client** (proven above), and throughput = the sum of your lanes' capacities. Anonymous-only = ~1 reply/45s under load (bursts end in honest 503+Retry-After, which OpenCode auto-retries). Each added free key multiplies throughput; the engine hides the seams.

## Files

- `ai-gateway/src/{never429,auth,lanes,dashboard,server}.ts` — engine, auth, registry, UI, wiring
- `ai-gateway/scripts/test-never429.ts` (18 tests) · `scripts/test-auth-flow.ts` (16 tests)
- `download/opencode-config.json` — ready OpenCode provider config
- Run: `cd ai-gateway && npm install && npm start` → dashboard on :3000
