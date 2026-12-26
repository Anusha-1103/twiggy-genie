import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test, { before, after } from 'node:test'
import * as intents from '../src/intent.mjs'
import { startServer } from '../src/server.mjs'

let model, connection, cfg
let observed = []
before(async () => {
  model = createServer(async (req, res) => {
    let data = ''
    for await (const part of req) data += part
    const request = JSON.parse(JSON.parse(data).messages.at(-1).content)
    observed.push(request)
    if (request.message.startsWith('stall')) return
    if (request.message.startsWith('unavailable')) return res.writeHead(503).end()
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ choices: [{ message: { content: request.message.startsWith('malformed') ? 'bad json' :
      JSON.stringify({ action: 'find', filters: { query: 'dosa' } }) } }] }))
  })
  model.listen(0, '127.0.0.1')
  await once(model, 'listening')
  cfg = { key: 'test-placeholder', model: 'local-model-test', url: `http://127.0.0.1:${model.address().port}` }
  connection = await startServer({ port: 0, dbPath: ':memory:', allowEval: true, planner: cfg })
})
after(async () => {
  await connection.close()
  model.closeAllConnections()
  await new Promise((resolve) => model.close(resolve))
})

test('model supplies the dish and ordinary action while explicit track, cancel, remove and cart stay local', () => {
  const model = { action: 'find', filters: { query: 'idli' } }
  assert.equal(intents.mergePlan({ action: 'clarify' }, model, 'something soft').filters.query, 'idli')
  assert.equal(intents.mergePlan({ action: 'find', filters: { query: 'dosa' } }, model, 'idli instead').filters.query, 'idli')
  for (const action of ['track', 'cancel', 'remove', 'cart']) {
    assert.deepEqual(intents.mergePlan({ action, target: 'explicit' }, model, ''), { action, target: 'explicit' })
  }
})

test('combine allergen lists and retain the stricter diet', () => {
  const result = intents.mergePlan({ action: 'find', filters: { diet: 'jain', allergens: ['peanut'] } },
    { action: 'find', filters: { diet: 'nonveg', allergens: ['peanut', 'dairy'] } }, '')
  assert.equal(result.filters.diet, 'jain')
  assert.deepEqual(result.filters.allergens.sort(), ['dairy', 'peanut'])
})

test('model budgets must appear in the current message and the smaller limit wins', () => {
  const local = { action: 'find', filters: { max_total: 400 } }
  const model = { action: 'find', filters: { max_total: 300 } }
  assert.equal(intents.mergePlan(local, model, 'something under ₹400').filters.max_total, 400)
  assert.equal(intents.mergePlan(local, model, '₹300, or ₹400 at most').filters.max_total, 300)
  assert.equal(intents.mergePlan({ action: 'clarify' }, model, 'I can spend ₹300').filters.max_total, 300)
})

test('model-only checkout, cancellation and removal are ignored', () => {
  for (const action of ['place_order', 'cancel', 'remove', 'empty_cart']) {
    assert.equal(intents.mergePlan({ action: 'clarify' }, { action }, 'surely something').action, 'clarify')
  }
})

test('planner falls back on provider error, malformed JSON and a slow reply', { timeout: 15000 }, async () => {
  for (const prefix of ['unavailable', 'malformed', 'stall']) {
    const result = await intents.planIntent(`${prefix} dosa`, { hasCart: false }, cfg)
    assert.equal(result.plan.filters.query, 'dosa')
    assert.equal(result.usage.engine, 'local_fallback')
  }
})

test('planner receives four prior messages and projected cart facts, with no account details or approval IDs', async () => {
  const post = (path, body, token) => fetch(connection.url + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  })
  const accountAddress = '10 Example Road'
  const { token } = await (await post('/api/eval/token', { city: 'Bengaluru', diet: 'veg', allergens: [], budget: 600,
    address: accountAddress })).json()
  const say = async (text) => (await post('/api/chat', { message: text }, token)).text()
  await say('hello')
  await say('order dosa')
  await say('thanks')
  await say('no')
  await say('show me idli options')
  const oldCalls = observed.length
  await say(`compare dosa at ${accountAddress}, contact demo@example.test`)
  const last = observed.at(-1)
  assert.equal(observed.length, oldCalls + 1)
  assert.deepEqual(last.history, ['order dosa', 'thanks', 'no', 'show me idli options'])
  assert.ok(last.cart.every((item) => Object.keys(item).sort().join(',') === 'name,price,quantity'))
  assert.ok(last.cart.length > 0)
  const sent = JSON.stringify(last)
  assert.doesNotMatch(sent, /Example Road|demo@example\.test|confirmation_id|description|coordinates/)
  assert.ok(!sent.includes(token))
  const beforeApprovals = observed.length
  await say('yes')
  await say('no')
  assert.equal(observed.length, beforeApprovals)
})
