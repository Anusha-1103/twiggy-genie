import { randomBytes, randomUUID, createHash, scrypt as derive, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'

const scrypt = promisify(derive)
const sessionLifetime = 7 * 86400000
const loginWindow = 15 * 60000
const maxLoginAttempts = 5
export const opaque = () => randomBytes(32).toString('base64url')
export const digest = (value) => createHash('sha256').update(value).digest('hex')

export class AppError extends Error {
  constructor(code, message, status = 400, retryAfter) {
    super(message)
    this.code = code
    this.status = status
    this.retryAfter = retryAfter
  }
}

export async function openStore(path = process.env.DB_PATH || 'storage/twiggy.sqlite', now = Date.now()) {
  const { DatabaseSync } = await import('node:sqlite')
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT UNIQUE, password TEXT, profile TEXT NOT NULL,
      temporary_expires INTEGER,
      cart TEXT NOT NULL DEFAULT '{"items":[],"constraints":{},"version":0}'
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chat_rules (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      rules TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS confirmations (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES users(id),
      version INTEGER NOT NULL, expires INTEGER NOT NULL, stage INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      created INTEGER NOT NULL, cancelled INTEGER NOT NULL DEFAULT 0, snapshot TEXT NOT NULL, confirmation_hash TEXT
    );
    CREATE INDEX IF NOT EXISTS orders_by_user ON orders(user_id, created);
    CREATE INDEX IF NOT EXISTS sessions_by_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS login_attempts (
      id INTEGER PRIMARY KEY, email_hash TEXT NOT NULL, attempted INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS login_attempts_by_email ON login_attempts(email_hash, attempted);
    CREATE TABLE IF NOT EXISTS daily_model_usage (
      day INTEGER PRIMARY KEY, calls INTEGER NOT NULL
    );
  `)
  transaction(db, () => {
    if (!db.prepare('PRAGMA table_info(users)').all().some(({ name }) => name === 'temporary_expires')) {
      db.exec('ALTER TABLE users ADD COLUMN temporary_expires INTEGER')
      // Old temporary accounts may already have lost their session row.
      db.prepare(`UPDATE users
        SET temporary_expires = COALESCE((SELECT MAX(expires) FROM sessions WHERE user_id = users.id), ?)
        WHERE email IS NULL`).run(now)
    }
    db.exec('CREATE INDEX IF NOT EXISTS users_by_temporary_expiry ON users(temporary_expires) WHERE email IS NULL')
    if (!db.prepare('PRAGMA table_info(orders)').all().some(({ name }) => name === 'confirmation_hash')) {
      db.exec('ALTER TABLE orders ADD COLUMN confirmation_hash TEXT')
    }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS order_confirmation ON orders(confirmation_hash) WHERE confirmation_hash IS NOT NULL')
  })
  return db
}

export function saveDailyBackup(db, dbPath, now = Date.now()) {
  if (dbPath === ':memory:') return
  const folder = join(dirname(dbPath), 'backups')
  const name = `twiggy-${new Date(now).toISOString().slice(0, 10)}.sqlite`
  const file = join(folder, name)
  if (existsSync(file)) return
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const staging = `${file}.${randomUUID()}.tmp`
  try {
    // SQLite writes a consistent snapshot, including changes still in the WAL.
    db.prepare('VACUUM INTO ?').run(staging)
    chmodSync(staging, 0o600)
    renameSync(staging, file)
  } finally {
    if (existsSync(staging)) unlinkSync(staging)
  }
  const older = readdirSync(folder).filter((name) => /^twiggy-\d{4}-\d{2}-\d{2}\.sqlite$/.test(name)).sort().reverse().slice(7)
  for (const backup of older) unlinkSync(join(folder, backup))
}

export function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = action()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function readChatRules(db, userId) {
  const row = db.prepare('SELECT rules FROM chat_rules WHERE user_id = ?').get(userId)
  return row ? JSON.parse(row.rules) : { allergens: [] }
}

export function saveChatRules(db, userId, rules) {
  db.prepare(`INSERT INTO chat_rules (user_id, rules) VALUES (?, ?)
    ON CONFLICT(user_id) DO UPDATE SET rules = excluded.rules`).run(userId, JSON.stringify(rules))
}

export function clearChatRules(db, userId) {
  db.prepare('DELETE FROM chat_rules WHERE user_id = ?').run(userId)
}

function issueSession(db, id, expires) {
  const token = opaque()
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(digest(token), id, expires)
  return { token }
}

export function createEvalUser(db, profile, now = Date.now()) {
  return transaction(db, () => {
    const id = randomUUID()
    const expires = now + sessionLifetime
    db.prepare('INSERT INTO users (id, profile, temporary_expires) VALUES (?, ?, ?)').run(id, JSON.stringify(profile), expires)
    return issueSession(db, id, expires)
  })
}

export async function signup(db, { email, password, profile }, now = Date.now) {
  const salt = randomBytes(16).toString('hex')
  const hash = await scrypt(password, salt, 64)
  return transaction(db, () => {
    if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
      throw new AppError('EMAIL_EXISTS', 'This email is already registered.', 409)
    }
    const id = randomUUID()
    db.prepare('INSERT INTO users (id, email, password, profile) VALUES (?, ?, ?, ?)')
      .run(id, email, `${salt}:${hash.toString('hex')}`, JSON.stringify(profile))
    return issueSession(db, id, now() + sessionLifetime)
  })
}

async function verifyPassword(db, user, email, password, now) {
  const emailHash = digest(email)
  const time = now()
  const attemptId = transaction(db, () => {
    const attempts = db.prepare(`SELECT COUNT(*) AS count, MIN(attempted) AS oldest FROM login_attempts
      WHERE email_hash = ? AND attempted > ?`).get(emailHash, time - loginWindow)
    if (attempts.count >= maxLoginAttempts) {
      const retryAfter = Math.ceil((attempts.oldest + loginWindow - time) / 1000)
      throw new AppError('LOGIN_THROTTLED', 'Too many password attempts. Please wait and try again.', 429, retryAfter)
    }
    const result = db.prepare('INSERT INTO login_attempts (email_hash, attempted) VALUES (?, ?)').run(emailHash, time)
    return result.lastInsertRowid
  })
  const [salt, hash] = (user?.password ?? `0:${'0'.repeat(128)}`).split(':')
  const attempt = await scrypt(password, salt, 64)
  if (!timingSafeEqual(attempt, Buffer.from(hash, 'hex')) || !user) {
    throw new AppError('INVALID_LOGIN', 'Check your email and password.', 401)
  }
  db.prepare('DELETE FROM login_attempts WHERE email_hash = ? AND id <= ?').run(emailHash, attemptId)
}

export async function login(db, { email, password }, now = Date.now) {
  const user = db.prepare('SELECT id, password FROM users WHERE email = ?').get(email)
  await verifyPassword(db, user, email, password, now)
  return transaction(db, () => {
    if (!db.prepare('SELECT id FROM users WHERE id = ?').get(user.id)) {
      throw new AppError('INVALID_LOGIN', 'Check your email and password.', 401)
    }
    return issueSession(db, user.id, now() + sessionLifetime)
  })
}

export function authenticate(db, token, now = Date.now()) {
  if (!token || !/^[\w-]{43}$/.test(token)) throw new AppError('UNAUTHORIZED', 'A valid bearer token is required.', 401)
  const session = db.prepare('SELECT user_id FROM sessions WHERE token_hash = ? AND expires > ?')
    .get(digest(token), now)
  if (!session) throw new AppError('UNAUTHORIZED', 'Sign in again to continue.', 401)
  return session.user_id
}

const accountDataTables = ['sessions', 'confirmations', 'orders', 'chat_rules']

export async function deleteAccount(db, userId, token, password, now = Date.now) {
  const user = db.prepare('SELECT email, password FROM users WHERE id = ? AND email IS NOT NULL').get(userId)
  if (!user) throw new AppError('REGISTERED_ACCOUNT_REQUIRED', 'This action requires a registered account.', 403)
  await verifyPassword(db, user, user.email, password, now)
  transaction(db, () => {
    if (authenticate(db, token, now()) !== userId) throw new AppError('UNAUTHORIZED', 'Sign in again to continue.', 401)
    for (const table of accountDataTables) db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(userId)
    db.prepare('DELETE FROM login_attempts WHERE email_hash = ?').run(digest(user.email))
    db.prepare('DELETE FROM users WHERE id = ?').run(userId)
  })
}

export function sweepExpiredAccounts(db, now = Date.now()) {
  transaction(db, () => {
    db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now)
    db.prepare('DELETE FROM login_attempts WHERE attempted <= ?').run(now - loginWindow)
    db.prepare('DELETE FROM daily_model_usage WHERE day < ?').run(Math.floor(now / 86400000))
    const expiredTemporary = 'SELECT id FROM users WHERE email IS NULL AND temporary_expires <= ?'
    const cutoff = now - sessionLifetime
    for (const table of accountDataTables) db.prepare(`DELETE FROM ${table} WHERE user_id IN (${expiredTemporary})`).run(cutoff)
    db.prepare(`DELETE FROM users WHERE id IN (${expiredTemporary})`).run(cutoff)
  })
}

export function reserveModelCall(db, limit, now = Date.now()) {
  if (limit === 0) return false
  const result = db.prepare(`INSERT INTO daily_model_usage (day, calls) VALUES (?, 1)
    ON CONFLICT(day) DO UPDATE SET calls = calls + 1 WHERE calls < ?`).run(Math.floor(now / 86400000), limit)
  return result.changes > 0
}
