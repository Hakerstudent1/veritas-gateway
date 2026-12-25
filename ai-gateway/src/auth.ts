// ===========================================================================
// auth.ts — login/signup, sessions, and per-user API keys.
//
// Design: zero external dependencies. Passwords are scrypt-hashed (N=16384,
// r=8, p=1) with per-user salt; sessions are 256-bit tokens in an HMAC-free
// opaque-token table (server-side state, cookie-bound). API keys are shown
// once at creation, stored only as sha256 hashes.
//
// The admin "play key" (sk-play-…) keeps unlimited, no-queue access — it is
// the operator key; regular user keys get a fair share.
// ===========================================================================
import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

export const DB_PATH = process.env.GATEWAY_DB || '/home/z/my-project/db/custom.db'

const db = new DatabaseSync(DB_PATH)
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL DEFAULT 'default',
  key_prefix TEXT NOT NULL,
  key_hash TEXT UNIQUE NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked INTEGER NOT NULL DEFAULT 0
);
`)

// ---------------------------------------------------------------------------
// password hashing (scrypt)
// ---------------------------------------------------------------------------
export function hashPassword(password: string, salt?: string): { hash: string; salt: string } {
  const s = salt ?? crypto.randomBytes(16).toString('hex')
  const hash = crypto.scryptSync(password, s, 64, { N: 16384, r: 8, p: 1 }).toString('hex')
  return { hash, salt: s }
}

export function verifyPassword(password: string, hash: string, salt: string): boolean {
  const { hash: candidate } = hashPassword(password, salt)
  const a = Buffer.from(candidate, 'hex')
  const b = Buffer.from(hash, 'hex')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

// ---------------------------------------------------------------------------
// users & sessions
// ---------------------------------------------------------------------------
export interface User { id: number; username: string; is_admin: number }

export function signup(username: string, password: string): { user?: User; error?: string; apiKey?: string } {
  const name = (username || '').trim()
  if (name.length < 3 || name.length > 32) return { error: 'username must be 3-32 characters' }
  if (!/^[a-zA-Z0-9_.-]+$/.test(name)) return { error: 'username: letters, digits, . _ - only' }
  if ((password || '').length < 8) return { error: 'password must be at least 8 characters' }
  const exists = db.prepare('SELECT id FROM users WHERE username = ?').get(name)
  if (exists) return { error: 'username already taken' }
  const { hash, salt } = hashPassword(password)
  const info = db.prepare('INSERT INTO users (username, password_hash, salt, created_at) VALUES (?, ?, ?, ?)')
    .run(name, hash, salt, Date.now())
  const user: User = { id: Number(info.lastInsertRowid), username: name, is_admin: 0 }
  // every signup automatically gets an API key so the account is instantly usable
  const apiKey = createApiKey(user.id, 'default')
  return { user, apiKey: apiKey?.plaintext }
}

export function login(username: string, password: string): User | null {
  const row = db.prepare('SELECT id, username, password_hash, salt, is_admin FROM users WHERE username = ?')
    .get((username || '').trim()) as any
  if (!row) return null
  if (!verifyPassword(password, row.password_hash, row.salt)) return null
  return { id: row.id, username: row.username, is_admin: row.is_admin }
}

export function createSession(userId: number): string {
  const token = crypto.randomBytes(32).toString('hex')
  db.prepare('INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(token, userId, Date.now(), Date.now() + 30 * 24 * 3600 * 1000)
  return token
}

export function sessionUser(token: string | undefined): User | null {
  if (!token) return null
  const row = db.prepare(
    'SELECT u.id, u.username, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?',
  ).get(token, Date.now()) as any
  return row ? { id: row.id, username: row.username, is_admin: row.is_admin } : null
}

export function deleteSession(token: string) {
  db.prepare('DELETE FROM sessions WHERE token = ?').run(token)
}

// ---------------------------------------------------------------------------
// per-user API keys (shown once, stored hashed)
// ---------------------------------------------------------------------------
export function createApiKey(userId: number, name: string): { plaintext: string } | null {
  const secret = crypto.randomBytes(24).toString('base64url')
  const plaintext = `sk-agw-${secret}`
  const hash = crypto.createHash('sha256').update(plaintext).digest('hex')
  db.prepare('INSERT INTO api_keys (user_id, name, key_prefix, key_hash, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(userId, name || 'default', plaintext.slice(0, 12), hash, Date.now())
  return { plaintext }
}

export function listApiKeys(userId: number) {
  return db.prepare(
    'SELECT id, name, key_prefix, created_at, last_used_at, revoked FROM api_keys WHERE user_id = ? AND revoked = 0 ORDER BY id DESC',
  ).all(userId)
}

export function revokeApiKey(userId: number, keyId: number) {
  db.prepare('UPDATE api_keys SET revoked = 1 WHERE id = ? AND user_id = ?').run(keyId, userId)
}

/** Look up an API key by plaintext. Returns the owning user or null. */
export function userByApiKey(plaintext: string): { user: User; keyId: number } | null {
  const hash = crypto.createHash('sha256').update(plaintext).digest('hex')
  const row = db.prepare(
    'SELECT id, user_id FROM api_keys WHERE key_hash = ? AND revoked = 0',
  ).get(hash) as any
  if (!row) return null
  const user = db.prepare('SELECT id, username, is_admin FROM users WHERE id = ?').get(row.user_id) as any
  if (!user) return null
  db.prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(Date.now(), row.id)
  return { user: { id: user.id, username: user.username, is_admin: user.is_admin }, keyId: row.id }
}

/** The operator's unlimited play key. v4.5 secret hygiene: the literal is
 *  gone from source. Precedence: env var → the runtime audit-key.txt (written
 *  at boot, gitignored, never in the repo) → fresh random on first boot. */
function loadPlayKey(): string {
  if (process.env.PLAY_KEY) return process.env.PLAY_KEY
  try {
    const fs = require('node:fs') as typeof import('node:fs')
    const p = '/home/z/my-project/audit-key.txt'
    if (fs.existsSync(p)) return fs.readFileSync(p, 'utf8').trim()
    const fresh = 'sk-play-' + crypto.randomBytes(24).toString('hex')
    fs.writeFileSync(p, fresh + '\n', { mode: 0o600 })
    return fresh
  } catch {
    return 'sk-play-' + crypto.randomBytes(24).toString('hex')
  }
}
export const PLAY_KEY = loadPlayKey()
export const PLAY_KEY_HASH = crypto.createHash('sha256').update(PLAY_KEY).digest('hex')

export function isPlayKey(token: string): boolean {
  return crypto.createHash('sha256').update(token).digest('hex') === PLAY_KEY_HASH
}
