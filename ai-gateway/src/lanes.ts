// ===========================================================================
// lanes.ts — multi-upstream lane registry with auto-discovery.
//
// The never-429 engine absorbs whatever lanes exist. This registry lets an
// operator paste a free API key (Groq, Gemini, Mistral, GitHub Models,
// OpenRouter, Pollinations token) and it becomes a lane automatically:
// identified by format, probed once for its live model catalog, registered
// with sensible weights. The engine then paces/fails over across ALL lanes.
//
// Key formats recognized (2026):
//   gsk_…                  → Groq          (generous free tier, tools-capable)
//   ghp_… / github_pat_…   → GitHub Models (free w/ GitHub account)
//   AIza…                  → Google Gemini (free tier)
//   sk-or-v1-…             → OpenRouter    (:free models, free w/ account)
//   pollinations token     → Pollinations  (seed tier, referrer-keyed)
// ===========================================================================
import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const DB_PATH = process.env.GATEWAY_DB || '/home/z/my-project/db/custom.db'
const db = new DatabaseSync(DB_PATH)
db.exec(`
CREATE TABLE IF NOT EXISTS upstream_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider TEXT NOT NULL,
  label TEXT NOT NULL,
  key_hash TEXT UNIQUE NOT NULL,
  added_by INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  added_at INTEGER NOT NULL
);
`)

export interface LaneConfig {
  name: string
  provider: string
  baseUrl: string
  key: string
  weight: number
  headers?: Record<string, string>
  note?: string
}

// ---------------------------------------------------------------------------
// provider detection (by key format)
// ---------------------------------------------------------------------------
export function detectProvider(key: string): { provider: string; baseUrl: string; weight: number; note?: string } | null {
  const k = (key || '').trim()
  if (/^gsk_[A-Za-z0-9]{20,}$/.test(k)) return { provider: 'groq', baseUrl: 'https://api.groq.com/openai/v1/chat/completions', weight: 50, note: 'Groq free tier — fast + generous' }
  if (/^(ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})$/.test(k)) return { provider: 'github', baseUrl: 'https://models.github.ai/inference/openai/chat/completions', weight: 40, note: 'GitHub Models — free with GitHub account' }
  if (/^AIza[A-Za-z0-9_-]{30,}$/.test(k)) return { provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions', weight: 40, note: 'Gemini API free tier' }
  if (/^sk-or-v1-[A-Za-z0-9]{40,}$/.test(k)) return { provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1/chat/completions', weight: 35, note: 'OpenRouter free models' }
  // pollinations tokens are opaque; anything else alphanumeric ≥20 chars we
  // conservatively try as a pollinations token (its most common use here)
  if (/^[A-Za-z0-9_-]{20,}$/.test(k)) return { provider: 'pollinations', baseUrl: 'https://text.pollinations.ai/openai', weight: 30, note: 'Pollinations token' }
  return null
}

// ---------------------------------------------------------------------------
// store (hashed — keys are never persisted in plaintext)
// ---------------------------------------------------------------------------
export function saveUpstreamKey(key: string, provider: string, label: string, addedBy?: number): { ok: boolean; error?: string } {
  const hash = crypto.createHash('sha256').update(key).digest('hex')
  try {
    db.prepare('INSERT INTO upstream_keys (provider, label, key_hash, added_by, added_at) VALUES (?, ?, ?, ?, ?)')
      .run(provider, label, hash, addedBy ?? null, Date.now())
    return { ok: true }
  } catch (e: any) {
    if (String(e?.message || '').includes('UNIQUE')) return { ok: false, error: 'key already added' }
    return { ok: false, error: 'failed to save key' }
  }
}

export function keyKnown(key: string): boolean {
  const hash = crypto.createHash('sha256').update(key).digest('hex')
  return !!db.prepare('SELECT id FROM upstream_keys WHERE key_hash = ?').get(hash)
}

export function listUpstreamKeys() {
  return db.prepare('SELECT id, provider, label, enabled, added_at FROM upstream_keys ORDER BY id DESC').all() as any[]
}

// ---------------------------------------------------------------------------
// The in-memory live registry the engine draws from. Server bootstraps this
// from the env (POLLINATIONS_TOKEN etc.) and from the saved keys table when
// the operator re-adds them via the dashboard (plaintext keys cannot be
// recovered from the DB — by design, operators paste once per boot or set env
// vars; see dashboard note).
// ---------------------------------------------------------------------------
export const registry = new Map<string, LaneConfig>()

export function registerLane(cfg: LaneConfig) {
  registry.set(cfg.name, cfg)
}

export function laneList(): LaneConfig[] {
  return [...registry.values()].sort((a, b) => b.weight - a.weight)
}
