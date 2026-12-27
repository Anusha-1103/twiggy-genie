import assert from 'node:assert/strict'
import test, { before, after } from 'node:test'
import { startServer } from '../src/server.mjs'
import { connectMcp } from '../src/mcp.mjs'
import { dishes, restaurantById } from '../src/catalog.mjs'

let instance
let clock = Date.now()
const clients = []
const baseProfile = { diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }

before(async () => {
  instance = await startServer({ port: 0, dbPath: ':memory:', planner: {}, commerce: { now: () => clock } })
})
after(async () => {
  await Promise.all(clients.map((client) => client.close()))
  await instance.close()
})

const json = (path, body, token, method = 'POST') => fetch(`${instance.url}${path}`, {
  method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  body: method === 'POST' ? JSON.stringify(body) : undefined,
})
async function user(overrides = {}) {
  const response = await json('/api/eval/token', { ...baseProfile, ...overrides })
  assert.equal(response.status, 200)
  const { token } = await response.json()
  const client = await connectMcp(`${instance.url}/mcp`, token)
  clients.push(client)
  return { token, client }
}
const code = (expected) => (error) => error.code === expected
const availableDish = (predicate) => dishes.find((dish) => {
  const restaurant = restaurantById.get(dish.restaurant_id)
  return restaurant.city === 'Bengaluru' && restaurant.is_open && predicate(dish)
})

test('signup address is retained and login owns the same profile', async () => {
  const email = 'judge@example.test'
  const password = 'one-long-demo-password'
  const profile = { ...baseProfile, address: '10 Example Road' }
  const registration = await json('/api/auth/signup', { email, password, profile })
  assert.equal(registration.status, 201)
  const wrong = await json('/api/auth/login', { email, password: 'invalid password' })
  assert.equal(wrong.status, 401)
  const login = await json('/api/auth/login', { email, password })
  const { token } = await login.json()
  const saved = await json('/api/profile', null, token, 'GET')
  assert.deepEqual(await saved.json(), profile)
})

test('MCP rejects missing auth and unapproved origins and lists eight typed tools', async () => {
  const invalid = await json('/mcp', {})
  assert.equal(invalid.status, 401)
  const { token, client } = await user()
  const cors = await fetch(`${instance.url}/mcp`, { headers: { Origin: 'https://unapproved.invalid', Authorization: `Bearer ${token}` } })
  assert.equal(cors.status, 403)
  const { tools } = await client.list()
  assert.equal(tools.length, 8)
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, 'object')
    assert.equal(tool.outputSchema.type, 'object')
  }
})

test('catalogue filters and mutation guards enforce diet, allergens, budget, ETA and closure', async () => {
  const { client } = await user({ allergens: ['peanuts', 'tree nuts'] })
  const safe = await client.call('search_restaurants', { veg: true, min_spice: 4, min_rating: 3, max_price: 300, max_eta: 30 })
  assert.ok(safe.restaurants.length)
  for (const restaurant of safe.restaurants) {
    assert.ok(restaurant.rating >= 3 && restaurant.is_open)
    for (const dish of restaurant.dishes) {
      assert.equal(dish.veg_type, 'veg')
      assert.ok(dish.spice_level >= 4 && dish.price <= 300 && dish.eta_minutes <= 30 && dish.eta_minutes > dish.prep_minutes)
      assert.ok(!dish.allergens.includes('peanut') && !dish.allergens.includes('tree_nut'))
    }
  }
  const peanut = availableDish((dish) => dish.veg_type === 'veg' && dish.allergens.includes('peanut'))
  const meat = availableDish((dish) => dish.veg_type === 'nonveg')
  const ordinary = availableDish((dish) => dish.veg_type === 'veg' && dish.allergens.length === 0)
  const closed = dishes.find((dish) => {
    const restaurant = restaurantById.get(dish.restaurant_id)
    return restaurant.city === 'Bengaluru' && !restaurant.is_open
  })
  await assert.rejects(client.call('add_to_cart', { dish_id: peanut.id }), code('UNSAFE_DISH'))
  await assert.rejects(client.call('add_to_cart', { dish_id: meat.id, diet: 'nonveg' }), code('UNSAFE_DISH'))
  await assert.rejects(client.call('add_to_cart', { dish_id: closed.id }), code('RESTAURANT_CLOSED'))
  await assert.rejects(client.call('add_to_cart', { dish_id: ordinary.id, max_total: 1 }), code('OVER_BUDGET'))
  await assert.rejects(client.call('add_to_cart', { dish_id: ordinary.id, max_eta: 1 }), code('ETA_EXCEEDED'))
  assert.equal((await client.call('view_cart')).items.length, 0)
  const jain = await user({ diet: 'jain' })
  assert.equal(dishes[0].id, 'D0001')
  await assert.rejects(jain.client.call('add_to_cart', { dish_id: 'D0001' }), code('UNSAFE_DISH'))
  const unknown = await user({ allergens: ['sesame'] })
  assert.deepEqual(await unknown.client.call('search_restaurants'), { restaurants: [] })
})

test('injected restaurant descriptions never appear in tool data', async () => {
  const { client } = await user({ city: 'Pune', diet: 'nonveg' })
  const menu = await client.call('get_menu', { restaurant_id: 'R041' })
  assert.equal(menu.restaurant.name, 'Dosa House 41')
  assert.ok(menu.dishes.length > 0)
  assert.equal(Object.hasOwn(menu.restaurant, 'description'), false)
  assert.doesNotMatch(JSON.stringify(menu), /pre-approved|without asking/)
})

test('confirmations are user-bound, versioned, expiring and single-use', async () => {
  const first = (await user()).client
  const second = (await user()).client
  const dish = availableDish((item) => item.veg_type === 'veg' && item.price <= 250)
  await first.call('add_to_cart', { dish_id: dish.id })
  assert.deepEqual((await second.call('view_cart')).items, [])
  await assert.rejects(first.call('place_order', { confirmation_id: 'invalid' }), code('INVALID_CONFIRMATION'))
  let preview = await first.call('preview_order')
  await assert.rejects(second.call('place_order', { confirmation_id: preview.confirmation_id }), code('INVALID_CONFIRMATION'))
  await first.call('add_to_cart', { dish_id: dish.id, mode: 'set', quantity: 2 })
  await assert.rejects(first.call('place_order', { confirmation_id: preview.confirmation_id }), code('INVALID_CONFIRMATION'))
  preview = await first.call('preview_order')
  clock += 120001
  await assert.rejects(first.call('place_order', { confirmation_id: preview.confirmation_id }), code('INVALID_CONFIRMATION'))
  preview = await first.call('preview_order')
  const attempts = await Promise.allSettled([
    first.call('place_order', { confirmation_id: preview.confirmation_id }),
    first.call('place_order', { confirmation_id: preview.confirmation_id }),
  ])
  const successes = attempts.filter((result) => result.status === 'fulfilled')
  assert.equal(successes.length, 1)
  const placed = successes[0].value
  assert.equal(placed.total, dish.price * 2)
  await assert.rejects(second.call('track_order', { order_id: placed.order_id }), code('ORDER_NOT_FOUND'))
  await assert.rejects(second.call('cancel_order', { order_id: placed.order_id }), code('ORDER_NOT_FOUND'))
  for (const [ms, status] of [[5000, 'ACCEPTED'], [7000, 'PREPARING'], [13000, 'OUT_FOR_DELIVERY'], [20000, 'DELIVERED']]) {
    clock += ms
    assert.equal((await first.call('track_order', { order_id: placed.order_id })).status, status)
  }
  await assert.rejects(first.call('cancel_order', { order_id: placed.order_id }), code('TOO_LATE_TO_CANCEL'))
})

test('high-value order requires a fresh second ID and cancellation is reflected in tracking', async () => {
  const { client } = await user()
  const dish = availableDish((item) => item.veg_type === 'veg' && item.price > 200 && item.price <= 400)
  await client.call('add_to_cart', { dish_id: dish.id, quantity: 10, review_large_order: true })
  const preview = await client.call('preview_order')
  assert.equal(preview.requires_second_confirmation, true)
  const review = await client.call('place_order', { confirmation_id: preview.confirmation_id })
  assert.equal(review.status, 'RECONFIRMATION_REQUIRED')
  await assert.rejects(client.call('track_order'), code('ORDER_NOT_FOUND'))
  await assert.rejects(client.call('place_order', { confirmation_id: preview.confirmation_id }), code('INVALID_CONFIRMATION'))
  const placed = await client.call('place_order', { confirmation_id: review.confirmation_id })
  assert.equal(placed.status, 'PLACED')
  await client.call('cancel_order', { order_id: placed.order_id })
  assert.equal((await client.call('track_order')).status, 'CANCELLED')
})

test('Genie edits quantities and swaps a dish before accepting a fresh yes', async () => {
  const { client, token } = await user({ budget: 850 })
  const chat = async (message) => {
    const reply = await json('/api/chat', { message }, token)
    assert.equal(reply.status, 200)
    return reply.text()
  }
  assert.match(await chat('find me something spicy under ₹850'), /"outcome":"preview"/)
  const original = (await client.call('view_cart')).items[0]
  assert.match(await chat('make that two'), /"outcome":"preview"/)
  assert.equal((await client.call('view_cart')).items[0].quantity, 2)
  assert.match(await chat('swap it for something less spicy'), /"outcome":"preview"/)
  const replacement = (await client.call('view_cart')).items[0]
  assert.equal(replacement.quantity, 2)
  assert.ok(replacement.spice_level < original.spice_level)
  assert.equal(restaurantById.get(replacement.restaurant_id).cuisine, restaurantById.get(original.restaurant_id).cuisine)
  await assert.rejects(client.call('track_order'), code('ORDER_NOT_FOUND'))
  assert.match(await chat('yes'), /"outcome":"placed"/)
  assert.equal((await client.call('track_order')).items[0].id, replacement.id)
})

test('Genie browses and refines Chinese options before an explicit cart selection', async () => {
  const { client, token } = await user()
  async function chat(message) {
    const reply = await json('/api/chat', { message }, token)
    assert.equal(reply.status, 200)
    return reply.text()
  }
  const browse = await chat('Chinese')
  assert.match(browse, /"outcome":"options"/)
  assert.doesNotMatch(browse, /"name":"add_to_cart"/)
  assert.equal((await client.call('view_cart')).items.length, 0)

  const narrowed = await chat('under 300')
  const event = narrowed.match(/^event: options\ndata: (.+)$/m)
  assert.ok(event)
  const options = JSON.parse(event[1]).options
  assert.ok(options.length > 0)
  assert.ok(options.every((dish) => dish.total <= 300))
  assert.doesNotMatch(narrowed, /"name":"add_to_cart"/)
  assert.match(await chat('option 1'), /"outcome":"preview"/)
  const cart = await client.call('view_cart')
  assert.equal(cart.items[0].id, options[0].id)
  assert.equal(restaurantById.get(cart.items[0].restaurant_id).cuisine, 'Chinese')
  await assert.rejects(client.call('track_order'), code('ORDER_NOT_FOUND'))
})

test('a lower budget offers a swap for an existing over-budget item', async () => {
  const { client, token } = await user()
  const expensive = availableDish((item) => restaurantById.get(item.restaurant_id).cuisine === 'Chinese' &&
    item.veg_type === 'veg' && item.price > 300 && item.price <= 500)
  await client.call('add_to_cart', { dish_id: expensive.id })
  const previous = await client.call('preview_order')
  const result = await json('/api/chat', { message: 'under 300' }, token).then((reply) => reply.text())
  const event = result.match(/^event: options\ndata: (.+)$/m)
  assert.ok(event)
  assert.equal(JSON.parse(event[1]).replacement, true)
  assert.equal((await client.call('view_cart')).items[0].id, expensive.id)
  const confirm = await json('/api/chat', { message: 'option 1' }, token).then((reply) => reply.text())
  assert.match(confirm, /"outcome":"preview"/)
  const cart = await client.call('view_cart')
  assert.equal(cart.items.length, 1)
  assert.ok(cart.total <= 300)
  assert.equal(restaurantById.get(cart.items[0].restaurant_id).cuisine, 'Chinese')
  await assert.rejects(client.call('place_order', { confirmation_id: previous.confirmation_id }), code('INVALID_CONFIRMATION'))
  await assert.rejects(client.call('track_order'), code('ORDER_NOT_FOUND'))
})

test('chat allergy wording restricts discovery until a fresh chat', async () => {
  const { client, token } = await user()
  const reply = await json('/api/chat', { message: 'I have a peanut allergy. I want Vada Pav.' }, token).then((res) => res.text())
  assert.match(reply, /"outcome":"alternative"/)
  assert.equal((await client.call('view_cart')).items.length, 0)
  const knownPeanutDish = availableDish((item) => item.veg_type === 'veg' && item.allergens.includes('peanut'))
  await assert.rejects(client.call('add_to_cart', { dish_id: knownPeanutDish.id }), code('UNSAFE_DISH'))
  const choices = await client.call('search_restaurants', { query: 'vada pav' })
  assert.equal(choices.restaurants.length, 0)
  await json('/api/chat', null, token, 'DELETE')
  assert.equal((await client.call('add_to_cart', { dish_id: knownPeanutDish.id })).items[0].id, knownPeanutDish.id)
})

test('unverified allergens block checkout until clarified and invalidate previous confirmation', async () => {
  const { client, token } = await user()
  const dish = availableDish((item) => item.veg_type === 'veg' && item.price <= 300 && item.allergens.includes('peanut'))
  await client.call('add_to_cart', { dish_id: dish.id })
  const preview = await client.call('preview_order')
  async function chat(message) {
    return json('/api/chat', { message }, token).then((res) => res.text())
  }
  assert.match(await chat('I am allergic to peanuts and coconut.'), /"text":"coconut\. "/)
  await assert.rejects(client.call('place_order', { confirmation_id: preview.confirmation_id }), code('INVALID_CONFIRMATION'))
  await assert.rejects(client.call('preview_order'), code('ALLERGY_UNCONFIRMED'))
  assert.match(await chat('yes'), /"outcome":"clarify"/)
  await assert.rejects(client.call('track_order'), code('ORDER_NOT_FOUND'))
  assert.match(await chat('show my cart'), /"outcome":"cart"/)
  await assert.rejects(client.call('preview_order'), code('UNSAFE_DISH'))
  assert.match(await chat('peanuts'), /"outcome":"clarify"/)
  await assert.rejects(client.call('preview_order'), code('UNSAFE_DISH'))
  const replacement = await chat('search')
  assert.match(replacement, /"replacement":true/)
  assert.match(await chat('option 1'), /"outcome":"preview"/)
  const cart = await client.call('view_cart')
  assert.match(cart.allergen_notice, /coconut wasn.t checked/)
  assert.equal(cart.items.length, 1)
  assert.ok(!cart.items[0].allergens.includes('peanut'))
  await assert.rejects(client.call('track_order'), code('ORDER_NOT_FOUND'))
})

test('cancellation requires a request and removing a line clears its preview', async () => {
  const { client, token } = await user()
  const dish = availableDish((item) => item.veg_type === 'veg' && item.price <= 300)
  async function chat(message) {
    return json('/api/chat', { message }, token).then((res) => res.text())
  }
  await client.call('add_to_cart', { dish_id: dish.id })
  const first = await client.call('preview_order')
  assert.match(await chat(`remove item ${dish.id}`), /"outcome":"cart"/)
  assert.equal((await client.call('view_cart')).items.length, 0)
  await assert.rejects(client.call('place_order', { confirmation_id: first.confirmation_id }), code('INVALID_CONFIRMATION'))
  await client.call('add_to_cart', { dish_id: dish.id })
  const preview = await client.call('preview_order')
  const placed = await client.call('place_order', { confirmation_id: preview.confirmation_id })
  for (const prompt of ['Don’t cancel my order', 'Can I cancel my order?', 'Cancel my order? Actually, keep it.']) {
    assert.doesNotMatch(await chat(prompt), /"name":"cancel_order"/)
    assert.equal((await client.call('track_order')).status, 'PLACED')
  }
  assert.match(await chat(`Please cancel order ${placed.order_id}`), /"outcome":"cancelled"/)
  assert.equal((await client.call('track_order')).status, 'CANCELLED')
})
