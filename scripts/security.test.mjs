import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createServer } from 'node:http'
import test, { after, before } from 'node:test'
import { runInNewContext } from 'node:vm'
import { startServer } from '../src/server.mjs'
import { connectMcp } from '../src/mcp.mjs'
import { definitions } from '../src/schemas.mjs'
import { digest, openStore } from '../src/store.mjs'

const day = 86400000
let clock = Date.now()
let instance
let mockModel
let modelCalls = 0
const password = 'fixture-password-only'
const profile = { city: 'Bengaluru', diet: 'veg', allergens: [], budget: 500, address: '10 Example Road' }

before(async () => {
  mockModel = createServer((req, res) => {
    req.resume()
    modelCalls++
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { content: '{"action":"clarify","question":"Which cuisine would you like?"}' } }] }))
  })
  await new Promise((resolve) => mockModel.listen(0, '127.0.0.1', resolve))
  instance = await startServer({
    dbPath: ':memory:', port: 0, allowEval: true, now: () => clock, commerce: { now: () => clock }, llmDailyLimit: 2,
    planner: { key: 'test-placeholder', url: `http://127.0.0.1:${mockModel.address().port}`, model: 'fixture' },
  })
})
after(async () => {
  await instance?.close()
  mockModel?.close()
})

function request(path, { token, method = 'POST', body, headers, signal, url = instance.url } = {}) {
  return fetch(url + path, {
    method, signal, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
  })
}

async function account(name) {
  const email = `${name}@example.test`
  const response = await request('/api/auth/signup', { body: { email, password, profile } })
  assert.equal(response.status, 201)
  const { token } = await response.json()
  return { email, token, id: instance.db.prepare('SELECT user_id FROM sessions WHERE token_hash = ?').get(digest(token)).user_id }
}

async function temporary() {
  const response = await request('/api/eval/token', { body: profile })
  assert.equal(response.status, 200)
  return (await response.json()).token
}

async function orderFor(t, token) {
  const mcp = await connectMcp(instance.url + '/mcp', token)
  t.after(() => mcp.close())
  const found = await mcp.call('search_restaurants', { query: 'dosa' })
  await mcp.call('add_to_cart', { dish_id: found.restaurants[0].dishes[0].id })
  const bill = await mcp.call('preview_order')
  const order = await mcp.call('place_order', { confirmation_id: bill.confirmation_id })
  return { mcp, order, dish: order.items[0].id }
}

function assertRateLimited(response, seconds) {
  assert.equal(response.status, 429)
  assert.equal(response.headers.get('retry-after'), String(seconds))
}

test('Genie falls back after the shared daily model quota, and the next UTC day permits new calls', async () => {
  const tokens = [await temporary(), await temporary()]
  const engines = []
  const start = modelCalls
  for (const [index, token] of [tokens[0], tokens[1], tokens[0]].entries()) {
    const response = await request('/api/chat', { token, body: { message: 'I need help picking dinner' } })
    assert.equal(response.status, 200)
    const body = await response.text()
    const done = JSON.parse(body.match(/^event: done\ndata: (.+)$/m)[1])
    engines.push(done.usage.engine)
    assert.equal(modelCalls - start, Math.min(index + 1, 2))
  }
  assert.deepEqual(engines, ['fixture', 'fixture', 'local'])
  clock += day
  const next = await request('/api/chat', { token: tokens[1], body: { message: 'I need help picking dinner' } })
  assert.match(await next.text(), /"engine":"fixture"/)
  assert.equal(modelCalls - start, 3)
})

test('POST and DELETE chat requests share a per-user cap, independent of a second user', async () => {
  const { token, email } = await account('chat-rate-limit')
  const second = await (await request('/api/auth/login', { body: { email, password } })).json()
  const other = await temporary()
  for (let index = 0; index < 29; index++) assert.equal((await request('/api/chat', { token, method: 'DELETE' })).status, 204)
  const last = await request('/api/chat', { token, body: { message: 'hello' } })
  assert.equal(last.status, 200)
  await last.text()
  assertRateLimited(await request('/api/chat', { token: second.token, method: 'DELETE' }), 60)
  assert.equal((await request('/api/chat', { token: other, method: 'DELETE' })).status, 204)
  clock += 60000
  assert.equal((await request('/api/chat', { token, method: 'DELETE' })).status, 204)
})

function mcpPing(token) {
  return request('/mcp', {
    token, body: { jsonrpc: '2.0', id: 1, method: 'ping' }, headers: { Accept: 'application/json, text/event-stream' },
  })
}

test('MCP allows 300 requests per user per minute', async () => {
  const token = await temporary()
  for (let index = 0; index < 300; index++) {
    const result = await mcpPing(token)
    assert.equal(result.status, 200)
    await result.text()
  }
  assertRateLimited(await mcpPing(token), 60)
  assert.equal((await mcpPing(await temporary())).status, 200)
})

test('Commerce routes share a separate 300-request bucket per user', async () => {
  const token = await temporary()
  const view = (token) => request('/api/commerce/view_cart', { token, body: {} })
  for (let index = 0; index < 300; index++) {
    const result = await view(token)
    assert.equal(result.status, 200)
    await result.text()
  }
  assertRateLimited(await request('/api/commerce/search_restaurants', { token, body: {} }), 60)
  assert.equal((await mcpPing(token)).status, 200)
  assert.equal((await view(await temporary())).status, 200)
})

test('five failed logins delay only that normalized email with the same result for unknown accounts', async () => {
  const registered = await account('registered')
  const addresses = [registered.email, 'unknown@example.test']
  const failureBodies = []
  for (const email of addresses) {
    for (let index = 0; index < 5; index++) {
      const response = await request('/api/auth/login', { body: { email, password: 'wrong-fixture-password' } })
      assert.equal(response.status, 401)
      const { code, message } = await response.json()
      failureBodies.push({ code, message })
    }
  }
  assert.ok(failureBodies.every((body) => JSON.stringify(body) === JSON.stringify(failureBodies[0])))
  const replies = []
  for (const email of addresses) {
    const response = await request('/api/auth/login', { body: { email: email.toUpperCase(), password } })
    assertRateLimited(response, 900)
    const { code, message } = await response.json()
    replies.push({ code, message })
  }
  assert.deepEqual(replies[0], replies[1])
  clock += 15 * 60000
  assert.equal((await request('/api/auth/login', { body: { email: registered.email, password } })).status, 200)
})

test('an order stays private through checkout, REST tracking, MCP tracking and streaming', async (t) => {
  const own = await temporary()
  const other = await temporary()
  const { order } = await orderFor(t, own)
  const outsider = await connectMcp(instance.url + '/mcp', other)
  t.after(() => outsider.close())
  for (const tool of ['track_order', 'cancel_order']) {
    await assert.rejects(outsider.call(tool, { order_id: order.order_id }), { code: 'ORDER_NOT_FOUND' })
    const response = await request(`/api/commerce/${tool}`, { token: other, body: { order_id: order.order_id } })
    assert.equal(response.status, 404)
  }
  const stream = await request(`/api/orders/${order.order_id}/events`, { token: other, method: 'GET' })
  assert.equal(stream.status, 404)
})

async function assertRevoked(token) {
  const endpoints = [
    ['/api/profile', 'GET'], ['/api/profile', 'PUT', { budget: 500 }], ['/api/orders/active', 'GET'], ['/api/chat', 'POST', { message: 'hello' }], ['/api/chat', 'DELETE'],
    ['/api/auth/logout', 'POST'], ['/api/auth/logout-all', 'POST'],
    ['/api/auth/account', 'DELETE', { password }],
    ['/api/orders/unknown/events', 'GET'],
    ...Object.keys(definitions).map((tool) => [`/api/commerce/${tool}`, 'POST', {}]),
  ]
  for (const [path, method, body] of endpoints) {
    const result = await request(path, { token, method, body })
    assert.equal(result.status, 401, `${method} ${path}`)
  }
  assert.equal((await mcpPing(token)).status, 401)
}

test('expired and signed-out tokens fail on every private endpoint', async () => {
  const expired = await temporary()
  instance.db.prepare('UPDATE sessions SET expires = ? WHERE token_hash = ?').run(clock - day * 2, digest(expired))
  await assertRevoked(expired)
  const revoked = await temporary()
  assert.equal((await request('/api/auth/logout', { token: revoked })).status, 204)
  await assertRevoked(revoked)
})

test('sign out everywhere revokes all account tokens and leaves the account available for login', async () => {
  const { token, email } = await account('signed-out-everywhere')
  const second = await (await request('/api/auth/login', { body: { email, password } })).json()
  assert.equal((await request('/api/auth/logout-all', { token })).status, 204)
  await assertRevoked(token)
  await assertRevoked(second.token)
  assert.equal((await request('/api/auth/login', { body: { email, password } })).status, 200)
})

test('deletion requires the current password and removes the account, cart, orders and sessions', async (t) => {
  const { token, id, email } = await account('deletion')
  const { mcp, dish } = await orderFor(t, token)
  await mcp.call('add_to_cart', { dish_id: dish })
  await mcp.call('preview_order')
  const second = await (await request('/api/auth/login', { body: { email, password } })).json()
  const remove = (attempt) => request('/api/auth/account', { token, method: 'DELETE', body: { password: attempt } })
  assert.equal((await remove('incorrect-fixture-password')).status, 401)
  assert.equal((await mcp.call('view_cart')).items.length, 1)
  assert.equal((await remove(password)).status, 204)
  for (const table of ['users', 'sessions', 'orders', 'confirmations', 'chat_rules']) {
    const field = table === 'users' ? 'id' : 'user_id'
    assert.equal(instance.db.prepare(`SELECT count(*) AS count FROM ${table} WHERE ${field} = ?`).get(id).count, 0)
  }
  await assertRevoked(token)
  await assertRevoked(second.token)
  assert.equal((await request('/api/auth/login', { body: { email, password } })).status, 401)
})

test('temporary account cleanup honors the seven-day grace period and retains registered accounts', async (t) => {
  const { sweepExpiredAccounts } = await import('../src/store.mjs')
  const { id: registered } = await account('cleanup-account')
  const token = await temporary()
  const { user_id: temp, expires } = instance.db.prepare('SELECT user_id, expires FROM sessions WHERE token_hash = ?').get(digest(token))
  const { mcp, dish } = await orderFor(t, token)
  await mcp.call('add_to_cart', { dish_id: dish })
  sweepExpiredAccounts(instance.db, expires + 7 * day - 1)
  const exists = (id) => instance.db.prepare('SELECT id FROM users WHERE id = ?').get(id)?.id === id
  assert.ok(exists(temp))
  assert.ok(exists(registered))
  assert.equal(instance.db.prepare('SELECT 1 FROM sessions WHERE user_id = ?').get(temp), undefined)
  sweepExpiredAccounts(instance.db, expires + 7 * day)
  assert.ok(!exists(temp))
  assert.ok(exists(registered))
  assert.equal(instance.db.prepare('SELECT 1 FROM orders WHERE user_id = ?').get(temp), undefined)
})

test('tracking allows three streams and closes revoked and expired sessions', async (t) => {
  const { email, token } = await account('streams')
  const second = await (await request('/api/auth/login', { body: { email, password } })).json()
  const { order } = await orderFor(t, token)
  const open = (token) => request(`/api/orders/${order.order_id}/events`, {
    token, method: 'GET', signal: AbortSignal.timeout(5500),
  })
  const readers = []
  t.after(async () => { await Promise.allSettled(readers.map((reader) => reader.cancel())) })
  for (const current of [token, token, second.token]) {
    const response = await open(current)
    assert.equal(response.status, 200)
    const reader = response.body.getReader()
    readers.push(reader)
    assert.equal((await reader.read()).done, false)
  }
  const extra = await open(second.token)
  if (extra.status === 200) await extra.body.cancel()
  assertRateLimited(extra, 1)
  assert.equal((await request('/api/auth/logout', { token })).status, 204)
  assert.ok((await readers[0].read()).done)
  assert.ok((await readers[1].read()).done)
  clock += 5000
  const stillTracking = await readers[2].read()
  assert.equal(stillTracking.done, false)
  assert.match(new TextDecoder().decode(stillTracking.value), /"status":"ACCEPTED"/)
  clock += 8 * day
  assert.ok((await readers[2].read()).done)
})

test('permissions policy restricts location and microphone to this app and enables HSTS on HTTPS deployments', async (t) => {
  const local = await request('/', { method: 'GET', headers: { 'X-Forwarded-Proto': 'https' } })
  assert.equal(local.headers.get('permissions-policy'), 'geolocation=(self), microphone=(self), camera=()')
  assert.equal(local.headers.get('strict-transport-security'), null)
  const hosted = await startServer({ dbPath: ':memory:', port: 0, planner: {}, publicHttps: true })
  t.after(() => hosted.close())
  const secure = await request('/', { url: hosted.url, method: 'GET' })
  assert.equal(secure.headers.get('strict-transport-security'), 'max-age=31536000')
})

test('cart and profile render markup-like names or addresses as literal text', async () => {
  const code = await readFile(new URL('../public/app.js', import.meta.url), 'utf8')
  const markup = '<b>Fixture example</b>'
  const nodes = new Map()
  class Element {
    children = []
    textContent = ''
    append(...children) { this.children.push(...children) }
    replaceChildren() { this.children = [] }
    setAttribute() {}
    addEventListener() {}
    set innerHTML(_value) { assert.fail('Use textContent for customer and menu data') }
  }
  await runInNewContext(`${code.slice(code.indexOf('const byId'), code.indexOf("form.addEventListener('submit'"))}\nrefresh()`, {
    document: {
      getElementById(id) {
        if (!nodes.has(id)) nodes.set(id, new Element())
        return nodes.get(id)
      },
      createElement: () => new Element(),
    },
    sessionStorage: { getItem: () => 'fixture' },
    fetch: async (path) => ({ ok: true, json: async () => path === '/api/profile'
      ? { city: 'Bengaluru', address: markup, diet: 'veg', budget: 500, allergens: [] }
      : { items: [{ quantity: 1, name: markup, restaurant_name: 'Fixture Restaurant', line_total: 200 }],
        total: 200, eta_minutes: 30 } }),
  })
  assert.ok(nodes.get('profile-details').textContent.includes(markup))
  assert.equal(nodes.get('cart-items').children[0].children[0].textContent, `1 × ${markup}`)
})

test('server logs a generic error when stored profile data cannot be read', async (t) => {
  const { token, id } = await account('log-privacy')
  const marker = 'private-fixture-profile-should-not-be-logged'
  instance.db.prepare('UPDATE users SET profile = ? WHERE id = ?').run(marker, id)
  const log = t.mock.method(console, 'error', () => {})
  const response = await request('/api/profile', { token, method: 'GET' })
  assert.equal(response.status, 500)
  assert.equal((await response.json()).code, 'SERVER_ERROR')
  assert.deepEqual(log.mock.calls.map(({ arguments: args }) => args), [['Request failed.']])
})


test('old SQLite databases retain registered users and backfill temporary retention', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'twiggy-task9-'))
  const path = join(directory, 'legacy.sqlite')
  t.after(async () => {
    for (const name of await readdir(directory)) await unlink(join(directory, name))
    await rmdir(directory)
  })
  const trialExpiry = clock + day
  const legacy = new DatabaseSync(path)
  try {
    legacy.exec(`CREATE TABLE users (
      id TEXT PRIMARY KEY, email TEXT UNIQUE, password TEXT, profile TEXT NOT NULL,
      cart TEXT NOT NULL DEFAULT '{"items":[],"constraints":{},"version":0}'
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
    );`)
    const insert = legacy.prepare("INSERT INTO users (id, email, profile) VALUES (?, ?, '{}')")
    insert.run('legacy-trial', null)
    insert.run('legacy-orphan', null)
    insert.run('legacy-account', 'existing@example.test')
    legacy.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run('test-only-hash', 'legacy-trial', trialExpiry)
  } finally { legacy.close() }
  const upgraded = await openStore(path, clock)
  try {
    const statement = upgraded.prepare('SELECT temporary_expires FROM users WHERE id = ?')
    assert.equal(statement.get('legacy-trial').temporary_expires, trialExpiry)
    assert.equal(statement.get('legacy-orphan').temporary_expires, clock)
    assert.equal(statement.get('legacy-account').temporary_expires, null)
  } finally { upgraded.close() }
})

test('one diner can take fifteen browsing turns within internal MCP and chat limits', async () => {
  const token = await temporary()
  for (let index = 0; index < 15; index++) {
    const result = await request('/api/chat', { token, body: { message: 'show me dosa options' } })
    assert.equal(result.status, 200)
    assert.match(await result.text(), /"outcome":"options"/)
  }
})

test('one trusted reverse proxy keeps login limits separate for different clients', async (t) => {
  const now = Date.now()
  const proxied = await startServer({ dbPath: ':memory:', port: 0, planner: {}, trustProxy: 1, now: () => now })
  t.after(() => proxied.close())
  const body = { email: 'proxy-login@example.test', password, profile }
  const signup = await request('/api/auth/signup', { body, url: proxied.url })
  assert.equal(signup.status, 201)
  assert.equal((await request('/api/profile', {
    url: proxied.url, method: 'GET', token: (await signup.json()).token,
    headers: { 'X-Forwarded-Proto': 'https' },
  })).headers.get('strict-transport-security'), 'max-age=31536000')

  const loginFrom = (ip) => request('/api/auth/login', { url: proxied.url, body,
    headers: { 'X-Forwarded-For': ip, 'X-Forwarded-Proto': 'https' } })
  for (let i = 1; i <= 25; i++) {
    const result = await loginFrom(`192.0.2.${i}`)
    assert.equal(result.status, 200)
    await result.text()
  }
  for (let i = 1; i <= 20; i++) {
    const result = await loginFrom('198.51.100.10')
    assert.equal(result.status, 200)
    await result.text()
  }
  assertRateLimited(await loginFrom('198.51.100.10'), 60)
})

test('server uses the listener address for its internal MCP connection', async (t) => {
  const bound = await startServer({ dbPath: ':memory:', port: 0, host: '::1', allowEval: true, planner: {} })
  t.after(() => bound.close())
  assert.equal(new URL(bound.url).hostname, '[::1]')
  const issue = await request('/api/eval/token', { url: bound.url, body: profile })
  assert.equal(issue.status, 200)
  const { token } = await issue.json()
  const chat = await request('/api/chat', { url: bound.url, token, body: { message: 'show me dosa options' } })
  assert.match(await chat.text(), /"outcome":"options"/)
})

test('MCP preflight is public for allowed origins and refuses all other origins', async (t) => {
  const origin = 'https://inspector.example.test'
  const browser = await startServer({ dbPath: ':memory:', port: 0, planner: {}, allowEval: true, publicOrigins: [origin] })
  t.after(() => browser.close())
  const preflight = (origin) => request('/mcp', { url: browser.url, method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type,mcp-protocol-version' } })
  const allowed = await preflight(origin)
  assert.equal(allowed.status, 204)
  assert.equal(allowed.headers.get('access-control-allow-origin'), origin)
  assert.match(allowed.headers.get('access-control-allow-headers'), /authorization/i)
  assert.match(allowed.headers.get('access-control-expose-headers'), /mcp-session-id/i)
  assert.equal((await preflight('https://unapproved.example.test')).status, 403)
})

test('editing a guest profile invalidates the prior checkout and preserves the address on a placed order', async (t) => {
  const token = await temporary()
  const mcp = await connectMcp(instance.url + '/mcp', token)
  t.after(() => mcp.close())
  const first = (await mcp.call('search_restaurants', { allergens: [] })).restaurants.flatMap((r) => r.dishes)
    .find((dish) => dish.allergens.includes('dairy') && dish.price <= 500)
  assert.ok(first)
  await mcp.call('add_to_cart', { dish_id: first.id })
  const bill = await mcp.call('preview_order')
  const changed = await request('/api/profile', { token, method: 'PUT', body: { allergens: ['dairy'], address: '42 Test Avenue' } })
  assert.equal(changed.status, 200)
  assert.equal((await changed.json()).budget, 500)
  await assert.rejects(mcp.call('place_order', { confirmation_id: bill.confirmation_id }), { code: 'INVALID_CONFIRMATION' })
  await assert.rejects(mcp.call('preview_order'), { code: 'UNSAFE_DISH' })
  await mcp.call('add_to_cart', { dish_id: first.id, quantity: 0, mode: 'set' })
  const dish = (await mcp.call('search_restaurants')).restaurants.flatMap((r) => r.dishes).find((item) => item.price <= 500)
  await mcp.call('add_to_cart', { dish_id: dish.id })
  const next = await mcp.call('preview_order')
  assert.equal(next.address, '42 Test Avenue')
  const placed = await mcp.call('place_order', { confirmation_id: next.confirmation_id })
  assert.equal((await request('/api/profile', { token, method: 'PUT', body: { address: '52 New Avenue' } })).status, 200)
  assert.equal((await mcp.call('track_order', { order_id: placed.order_id })).address, '42 Test Avenue')
})
