import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { saveDailyBackup } from '../src/store.mjs'
import test from 'node:test'
import { startServer } from '../src/server.mjs'
import { connectMcp } from '../src/mcp.mjs'

const profile = { city: 'Bengaluru', diet: 'veg', allergens: [], budget: 600, address: '19 Example Road' }
const local = { dbPath: ':memory:', port: 0, allowEval: true, planner: {} }
const request = (app, path, { token, body, method = body === undefined ? 'GET' : 'POST' } = {}) =>
  fetch(app.url + path, { method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) } })
async function guest(app) {
  return (await (await request(app, '/api/eval/token', { body: profile })).json()).token
}
async function say(app, token, message) {
  const response = await request(app, '/api/chat', { token, body: { message } })
  return { status: response.status, frames: await response.text() }
}

test('acknowledged checkout recovers by exact receipt if the tool response is lost', async (t) => {
  let attempts = 0
  const app = await startServer({ ...local, async mcpConnect(url, token) {
    const client = await connectMcp(url, token)
    return { ...client, async call(name, args) {
      const answer = await client.call(name, args)
      if (name === 'place_order') {
        attempts++
        throw new TypeError('test transport closed after commit')
      }
      return answer
    } }
  } })
  t.after(() => app.close())
  const token = await guest(app)
  assert.match((await say(app, token, 'order dosa')).frames, /"outcome":"preview"/)
  assert.match((await say(app, token, 'yes')).frames, /"outcome":"placed"/)
  assert.equal(app.db.prepare('SELECT count(*) count FROM orders').get().count, 1)
  assert.equal(attempts, 1)
})

test('two approvals in flight create one order', async (t) => {
  const app = await startServer(local)
  t.after(() => app.close())
  const token = await guest(app)
  await say(app, token, 'order dosa')
  const replies = await Promise.all([say(app, token, 'yes'), say(app, token, 'yes')])
  assert.equal(replies.filter(({ frames }) => frames.includes('"outcome":"placed"')).length, 1)
  assert.equal(app.db.prepare('SELECT count(*) count FROM orders').get().count, 1)
})

test('health checks storage, log metadata omits private data, and errors carry the request ID', async (t) => {
  const logs = []
  const app = await startServer({ ...local, requestLogger: (event) => logs.push(event) })
  t.after(() => app.close())
  const healthy = await request(app, '/api/health')
  assert.deepEqual(await healthy.json(), { status: 'ok', restaurants: 120, dishes: 3000 })
  const token = await guest(app)
  await say(app, token, 'order dosa')
  assert.ok(logs.some((event) => event.route === '/api/chat' && event.tools.includes('preview_order') && event.model === 'local'))
  assert.doesNotMatch(JSON.stringify(logs), /Example Road|order dosa/i)
  assert.ok(!JSON.stringify(logs).includes(token))
  const original = app.db.prepare.bind(app.db)
  app.db.prepare = (sql) => { if (sql === 'SELECT 1') throw new Error('fixture storage offline'); return original(sql) }
  const broken = await request(app, '/api/health')
  assert.equal(broken.status, 503)
  assert.equal((await broken.json()).request_id, broken.headers.get('x-request-id'))
})

test('restart retains accounts, carts and active orders and creates a restorable backup', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'twiggy-restart-'))
  const dbPath = join(directory, 'twiggy.sqlite')
  let app = await startServer({ ...local, dbPath })
  t.after(async () => { await app.close(); await rm(directory, { recursive: true, force: true }) })
  const signup = await request(app, '/api/auth/signup', { body: {
    email: 'restart-fixture@example.test', password: 'local-test-password', profile,
  } })
  const { token } = await signup.json()
  await say(app, token, 'order dosa')
  await say(app, token, 'yes')
  const order = await (await request(app, '/api/commerce/track_order', { token, body: {} })).json()
  await say(app, token, 'order dosa')
  saveDailyBackup(app.db, dbPath, Date.now() + 86400000)
  await app.close()
  app = await startServer({ ...local, dbPath })
  const visible = await request(app, '/api/orders/active', { token })
  assert.equal((await visible.json()).order_id, order.order_id)
  const cart = await (await request(app, '/api/commerce/view_cart', { token, body: {} })).json()
  assert.equal(cart.items.length, 1)
  const files = await readdir(join(directory, 'backups'))
  const copies = files.filter((name) => name.endsWith('.sqlite')).sort()
  assert.equal(copies.length, 2)
  const restored = new DatabaseSync(join(directory, 'backups', copies.at(-1)), { readOnly: true })
  try { assert.equal(restored.prepare('SELECT id FROM orders').get().id, order.order_id) }
  finally { restored.close() }
  const stream = await request(app, `/api/orders/${order.order_id}/events`, { token })
  const reader = stream.body.getReader()
  await reader.read()
  const started = performance.now()
  await app.close()
  assert.ok(performance.now() - started < 10000)
  assert.equal((await reader.read()).done, true)
})

test('twenty simultaneous diners get independent, valid previews', async (t) => {
  const app = await startServer(local)
  t.after(() => app.close())
  const tokens = await Promise.all(Array.from({ length: 20 }, () => guest(app)))
  const started = performance.now()
  const previews = await Promise.all(tokens.map((token) => say(app, token, 'order dosa')))
  const ms = Math.round(performance.now() - started)
  assert.ok(previews.every(({ frames }) => frames.includes('"outcome":"preview"')))
  assert.equal(app.db.prepare('SELECT count(*) count FROM orders').get().count, 0)
  t.diagnostic(`20 concurrent chats reached preview in ${ms} ms wall time.`)
})
