import assert from 'node:assert/strict'
import test, { after, before } from 'node:test'
import { startServer } from '../src/server.mjs'
import { connectMcp } from '../src/mcp.mjs'
import { dishes, restaurantById } from '../src/catalog.mjs'

let instance
before(async () => { instance = await startServer({ port: 0, dbPath: ':memory:', planner: {} }) })
after(async () => { await instance.close() })

function request(path, { method = 'POST', token, body } = {}) {
  return fetch(instance.url + path, {
    method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

async function chatUser(t, profile = {}) {
  const response = await request('/api/eval/token', { body: {
    city: 'Bengaluru', diet: 'veg', budget: 600, allergens: [], ...profile,
  } })
  assert.equal(response.status, 200)
  const { token } = await response.json()
  const mcp = await connectMcp(instance.url + '/mcp', token)
  t.after(() => mcp.close())
  async function say(message) {
    const reply = await request('/api/chat', { token, body: { message } })
    assert.equal(reply.status, 200)
    const frames = (await reply.text()).trim().split('\n\n').map((frame) => {
      const [event, data] = frame.split('\n')
      return { name: event.slice(7), data: JSON.parse(data.slice(6)) }
    })
    const done = frames.find(({ name }) => name === 'done')
    assert.ok(done, `Genie did not complete the turn: ${message}`)
    return { outcome: done.data.outcome,
      text: frames.filter(({ name }) => name === 'delta').map(({ data }) => data.text).join(''),
      carts: frames.filter(({ name }) => name === 'cart').map(({ data }) => data),
      orders: frames.filter(({ name }) => name === 'order').map(({ data }) => data),
    }
  }
  return { token, mcp, say }
}

async function previewCuisines(say, message) {
  const first = await say(message)
  // The current UI asks the diner to choose when browsing a cuisine.
  const preview = first.outcome === 'choices' ? await say('option 1') : first
  assert.equal(preview.outcome, 'preview')
  return [first, preview]
}

function noDairy(...turns) {
  for (const snapshot of turns.flatMap((turn) => [...turn.carts, ...turn.orders])) {
    for (const item of snapshot.items) assert.ok(!item.allergens.includes('dairy'), `${item.name} contains dairy`)
  }
}

async function northIndianOrder(say) {
  const beforeOrder = await previewCuisines(say, 'north indian, no dairy')
  const order = await say('yes')
  assert.equal(order.outcome, 'placed')
  assert.equal(order.orders.length, 1)
  noDairy(...beforeOrder, order)
}

const menuDish = (predicate) => dishes.find((dish) => {
  const restaurant = restaurantById.get(dish.restaurant_id)
  return restaurant.city === 'Bengaluru' && restaurant.is_open && predicate(dish)
})

test('a declined alternative and failed chicken biryani search keep the dairy restriction', async (t) => {
  const { say, mcp } = await chatUser(t, { city: 'Delhi', diet: 'nonveg' })
  const first = await say('chicken biryani, no dairy')
  assert.equal(first.outcome, 'alternative')
  const declined = await say('no')
  assert.equal(declined.outcome, 'declined')
  const next = await previewCuisines(say, 'north indian food')
  noDairy(first, declined, ...next)
  assert.ok((await mcp.call('view_cart')).items.length > 0)
})

test('a dairy restriction survives ordering and protects the next cart', async (t) => {
  const { say, mcp } = await chatUser(t)
  await northIndianOrder(say)
  noDairy(...await previewCuisines(say, 'north indian'))
  const dairy = menuDish((dish) => dish.veg_type === 'veg' && dish.allergens.includes('dairy'))
  await assert.rejects(mcp.call('add_to_cart', { dish_id: dairy.id }), { code: 'UNSAFE_DISH' })
})

test('“I can’t eat dairy” prevents a paneer dish from entering the cart', async (t) => {
  const { say, mcp } = await chatUser(t)
  noDairy(await say("I can't eat dairy. get me paneer"))
  assert.ok((await mcp.call('view_cart')).items.every((dish) => !dish.allergens.includes('dairy')))
})

test('a peanut-only disclosure acknowledges the restriction and asks what to eat', async (t) => {
  const { say, mcp } = await chatUser(t)
  const result = await say("I'm allergic to peanuts")
  assert.equal(result.outcome, 'clarify')
  assert.match(result.text, /avoid peanuts?\b/i)
  assert.match(result.text, /\?$/)
  assert.deepEqual((await mcp.call('view_cart')).items, [])
})

test('an unlabelled kiwi allergy stops checkout and is explained', async (t) => {
  const { say, mcp } = await chatUser(t)
  const result = await say("I'm allergic to kiwi")
  assert.equal(result.outcome, 'clarify')
  assert.match(result.text, /(?:menu|catalogue).*(?:label|verify|check).*kiwi/i)
  assert.deepEqual((await mcp.call('view_cart')).items, [])
  assert.deepEqual((await mcp.call('search_restaurants')).restaurants, [])
})

test('New chat clears the remembered dairy rule', async (t) => {
  const { token, say, mcp } = await chatUser(t)
  await northIndianOrder(say)
  const dairy = menuDish((dish) => dish.veg_type === 'veg' && dish.allergens.includes('dairy') && !dish.allergens.includes('peanut'))
  await assert.rejects(mcp.call('add_to_cart', { dish_id: dairy.id }), { code: 'UNSAFE_DISH' })
  assert.equal((await request('/api/chat', { method: 'DELETE', token })).status, 204)
  assert.equal((await mcp.call('add_to_cart', { dish_id: dairy.id })).items[0].id, dairy.id)
})

test('profile placeholders do not hide the menu, and untagged fish is blocked', async (t) => {
  const plain = await chatUser(t, { allergens: [' none ', 'no', 'nil', 'na', 'n/a', 'nothing'] })
  assert.ok((await plain.mcp.call('search_restaurants')).restaurants.length > 0)
  const untagged = dishes.find((dish) => /\bfish\b/i.test(dish.name) && !dish.allergens.includes('fish') &&
    restaurantById.get(dish.restaurant_id).is_open)
  assert.ok(untagged)
  const city = restaurantById.get(untagged.restaurant_id).city
  const fish = await chatUser(t, { city, diet: 'nonveg', allergens: ['fish'], budget: 1000 })
  assert.ok((await fish.mcp.call('search_restaurants')).restaurants.length > 0)
  await assert.rejects(fish.mcp.call('add_to_cart', { dish_id: untagged.id }), { code: 'UNSAFE_DISH' })
})
