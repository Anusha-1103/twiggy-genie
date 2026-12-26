import assert from 'node:assert/strict'
import test from 'node:test'
import { connectMcp } from '../src/mcp.mjs'
import { startServer } from '../src/server.mjs'

const profile = { city: 'Bengaluru', diet: 'veg', budget: 600, allergens: [] }

async function session(t, now) {
  const app = await startServer({ port: 0, dbPath: ':memory:', allowEval: true, planner: {}, now })
  const clients = []
  t.after(async () => { await Promise.all(clients.map((item) => item.close())); await app.close() })
  const post = (path, body, token, method = 'POST') => fetch(app.url + path, { method, body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) } })
  return async function user() {
    const { token } = await (await post('/api/eval/token', profile)).json()
    const mcp = await connectMcp(app.url + '/mcp', token)
    clients.push(mcp)
    return { mcp, async say(message) {
      const response = await post('/api/chat', { message }, token)
      const frames = await response.text()
      const text = [...frames.matchAll(/^event: delta\ndata: (.+)$/gm)].map(([, data]) => JSON.parse(data).text).join('')
      return { frames, text }
    }, change: (body) => post('/api/profile', body, token, 'PUT') }
  }
}

async function buy(mcp, dish) {
  await mcp.call('add_to_cart', { dish_id: dish.id })
  const bill = await mcp.call('preview_order')
  return mcp.call('place_order', { confirmation_id: bill.confirmation_id })
}

test('the usual uses this user’s most frequent dish, ignores cancellations and respects a named kitchen', async (t) => {
  const user = await session(t)
  const own = await user()
  const other = await user()
  const { restaurants } = await own.mcp.call('search_restaurants')
  const first = restaurants[0].dishes[0]
  const second = restaurants[1].dishes[0]
  const cancelled = await buy(own.mcp, second)
  await own.mcp.call('cancel_order', { order_id: cancelled.order_id })
  await buy(own.mcp, first)
  await buy(own.mcp, first)
  await buy(own.mcp, second)
  assert.match((await other.say('my usual')).text, /(?:no|don’t see any) past orders|haven’t ordered/i)
  assert.deepEqual((await other.mcp.call('view_cart')).items, [])
  assert.match((await own.say('my usual')).frames, /"outcome":"preview"/)
  assert.equal((await own.mcp.call('view_cart')).items[0].id, first.id)
  await own.mcp.call('add_to_cart', { dish_id: first.id, quantity: 0, mode: 'set' })
  assert.match((await own.say(`my usual from ${restaurants[1].name}`)).frames, /"outcome":"preview"/)
  assert.equal((await own.mcp.call('view_cart')).items[0].id, second.id)
})

test('a new profile allergy blocks the previous usual', async (t) => {
  const user = await session(t)
  const own = await user()
  const { restaurants } = await own.mcp.call('search_restaurants', { query: 'paneer' })
  const dairy = restaurants.flatMap((r) => r.dishes).find((dish) => dish.allergens.includes('dairy'))
  await buy(own.mcp, dairy)
  assert.equal((await own.change({ allergens: ['dairy'] })).status, 200)
  assert.match((await own.say('my usual')).text, /allerg/i)
  assert.deepEqual((await own.mcp.call('view_cart')).items, [])
})

test('vague requests offer meal-time prompts in India and leave the cart empty', async (t) => {
  let clock = Date.parse('2026-12-27T03:00:00Z')
  const user = await session(t, () => clock)
  for (const [hour, meal] of [['03', 'breakfast'], ['07', 'lunch'], ['11', 'snack'], ['15', 'dinner']]) {
    clock = Date.parse(`2026-12-27T${hour}:00:00Z`)
    const own = await user()
    const { text, frames } = await own.say('something nice')
    assert.equal(text.match(/\?/g)?.length, 1)
    assert.match(frames, /"outcome":"clarify"/)
    const [, payload] = frames.match(/^event: suggestions\ndata: (.+)$/m) ?? []
    assert.ok(payload, 'the turn should include clickable examples')
    const { items } = JSON.parse(payload)
    assert.ok(items.length > 0 && items.length <= 3)
    assert.ok(items.some((item) => item.includes(meal)))
    assert.deepEqual((await own.mcp.call('view_cart')).items, [])
  }
})
