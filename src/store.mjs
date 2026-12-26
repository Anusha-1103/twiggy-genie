import { randomBytes, randomUUID, createHash, scrypt as derive, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

const scrypt = promisify(derive)
export const opaque = () => randomBytes(32).toString('base64url')
export const digest = (value) => createHash('sha256').update(value).digest('hex')

export class AppError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.code = code
    this.status = status
  }
}

export async function openStore(path = process.env.DB_PATH || 'storage/twiggy.sqlite') {
  const { DatabaseSync } = await import('node:sqlite')
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, email TEXT UNIQUE, password TEXT, profile TEXT NOT NULL,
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
      created INTEGER NOT NULL, cancelled INTEGER NOT NULL DEFAULT 0, snapshot TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS orders_by_user ON orders(user_id, created);
  `)
  return db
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

function issueSession(db, id) {
  const token = opaque()
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(digest(token), id, Date.now() + 7 * 86400000)
  return { token }
}

export function createEvalUser(db, profile) {
  return transaction(db, () => {
    const id = randomUUID()
    db.prepare('INSERT INTO users (id, profile) VALUES (?, ?)').run(id, JSON.stringify(profile))
    return issueSession(db, id)
  })
}

export async function signup(db, { email, password, profile }) {
  const salt = randomBytes(16).toString('hex')
  const hash = await scrypt(password, salt, 64)
  return transaction(db, () => {
    if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
      throw new AppError('EMAIL_EXISTS', 'This email is already registered.', 409)
    }
    const id = randomUUID()
    db.prepare('INSERT INTO users (id, email, password, profile) VALUES (?, ?, ?, ?)')
      .run(id, email, `${salt}:${hash.toString('hex')}`, JSON.stringify(profile))
    return issueSession(db, id)
  })
}

export async function login(db, { email, password }) {
  const user = db.prepare('SELECT id, password FROM users WHERE email = ?').get(email)
  const [salt, hash] = (user?.password ?? `0:${'0'.repeat(128)}`).split(':')
  const attempt = await scrypt(password, salt, 64)
  if (!timingSafeEqual(attempt, Buffer.from(hash, 'hex')) || !user) {
    throw new AppError('INVALID_LOGIN', 'Check your email and password.', 401)
  }
  return issueSession(db, user.id)
}

export function authenticate(db, token) {
  if (!token || !/^[\w-]{43}$/.test(token)) throw new AppError('UNAUTHORIZED', 'A valid bearer token is required.', 401)
  const session = db.prepare('SELECT user_id FROM sessions WHERE token_hash = ? AND expires > ?')
    .get(digest(token), Date.now())
  if (!session) throw new AppError('UNAUTHORIZED', 'Sign in again to continue.', 401)
  return session.user_id
}
