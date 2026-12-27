import assert from 'node:assert/strict'
import test, { after, before } from 'node:test'
import { startServer } from '../src/server.mjs'
import { connectMcp } from '../src/mcp.mjs'
import { dishes, restaurantById } from '../src/catalog.mjs'

let instance
let clock = Date.now()
before(async () => {
  instance = await startServer({ port: 0, dbPath: ':memory:', planner: {}, commerce: { now: () => clock } })
})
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
      calls: frames.filter(({ name, data }) => name === 'tool' && data.phase === 'running').map(({ data }) => data.name),
      carts: frames.filter(({ name }) => name === 'cart').map(({ data }) => data),
      options: frames.find(({ name }) => name === 'options')?.data.options ?? [],
      orders: frames.filter(({ name }) => name === 'order').map(({ data }) => data),
    }
  }
  return { token, mcp, say }
}

async function previewCuisines(say, message) {
  const first = await say(message)
  // The current UI asks the diner to choose when browsing a cuisine.
  const preview = first.outcome === 'options' ? await say('option 1') : first
  assert.equal(preview.outcome, 'preview')
  return [first, preview]
}

for (const [question, expected] of [
  ['is it spicy?', (dish) => new RegExp(`spice level ${dish.spice_level} out of 5`, 'i')],
  ['does it have dairy?', (dish) => new RegExp(`${dish.allergens.includes('dairy') ? 'lists dairy' : 'doesn.t list dairy'}.*traces from the kitchen`, 'i')],
  ['does it have onion?', () => /menu doesn.t list onion/i],
  ['how long will it take?', (dish) => new RegExp(`${dish.eta_minutes} minutes`, 'i')],
  ['is it veg?', () => /(?:menu|label).*vegetarian/i],
  ['does that contain dairy?', () => /dairy.*traces from the kitchen/i],
]) {
  test(`Step B: ${question} reads the bill without changing it`, async (t) => {
    const { say, mcp } = await chatUser(t, { diet: 'nonveg' })
    assert.equal((await say('dosa')).outcome, 'preview')
    const cart = await mcp.call('view_cart')
    assert.equal(cart.items.length, 1)
    const [dosa] = cart.items
    const answer = await say(question)
    assert.match(answer.text, expected(dosa))
    assert.match(answer.text, /shall I (?:place|order)/i)
    assert.deepEqual(answer.calls, ['view_cart'])
    assert.deepEqual(await mcp.call('view_cart'), cart)
    assert.deepEqual(answer.orders, [])
    const order = await say('yes')
    assert.equal(order.outcome, 'placed')
    assert.deepEqual(order.orders[0].items, [dosa])
    const meat = await mcp.call('search_restaurants', { query: 'chicken' })
    assert.ok(meat.restaurants.some((restaurant) => restaurant.dishes.some((dish) => dish.veg_type === 'nonveg')))
  })
}

function noDairy(...turns) {
  for (const snapshot of turns.flatMap((turn) => [...turn.carts, ...turn.orders])) {
    for (const item of snapshot.items) assert.ok(!item.allergens.includes('dairy'), `${item.name} contains dairy`)
  }
}

test('Step C: veg biryani only restricts that request on a non-vegetarian account', async (t) => {
  const { say, mcp } = await chatUser(t, { city: 'Mumbai', diet: 'nonveg', budget: 1000 })
  assert.equal((await say('order veg biryani')).outcome, 'preview')
  const first = await mcp.call('view_cart')
  assert.ok(first.items.some((item) => item.veg_type === 'veg' && /biryani/i.test(item.name)))
  assert.equal((await say('no')).outcome, 'declined')
  assert.equal((await say('order chicken biryani')).outcome, 'preview')
  const next = await mcp.call('view_cart')
  assert.ok(next.items.some((item) => item.veg_type === 'nonveg' && /chicken biryani/i.test(item.name)))
  assert.deepEqual(await mcp.call('track_order').catch(({ code }) => code), 'ORDER_NOT_FOUND')
})

for (const declaration of ["I'm vegetarian", 'I only eat veg', 'main veg hoon', 'I am Jain']) {
  test(`Step C: ${declaration} sets an ongoing diet`, async (t) => {
    const { say, mcp } = await chatUser(t, { city: 'Mumbai', diet: 'nonveg', budget: 1000 })
    await say(declaration)
    await say('order chicken biryani')
    assert.ok((await mcp.call('view_cart')).items.every((item) => item.veg_type === 'veg'))
    const search = await mcp.call('search_restaurants')
    const shares = search.restaurants.flatMap((restaurant) => restaurant.dishes)
    assert.ok(shares.length > 0)
    assert.ok(shares.every((dish) => dish.veg_type === 'veg' && (declaration !== 'I am Jain' || dish.jain_friendly)))
  })
}

test('Step C: a saved vegetarian diet still applies after a vague all-food request', async (t) => {
  const { say, mcp } = await chatUser(t, { city: 'Mumbai', diet: 'veg', budget: 1000 })
  await say('order chicken biryani')
  assert.ok((await mcp.call('view_cart')).items.every((item) => item.veg_type === 'veg'))
  await say('I eat everything now')
  await say('order chicken biryani')
  assert.ok((await mcp.call('view_cart')).items.every((item) => item.veg_type === 'veg'))
  assert.deepEqual((await mcp.call('search_restaurants', { query: 'chicken biryani' })).restaurants, [])
})

test('Step D: acknowledging kiwi never orders, and later bills still warn about kiwi', async (t) => {
  const { say, mcp } = await chatUser(t)
  assert.match((await say("I'm allergic to kiwi")).text, /kiwi.*continue anyway\?/i)
  const acknowledgement = await say('yes')
  assert.equal(acknowledgement.outcome, 'clarify')
  assert.ok(!acknowledgement.calls.includes('place_order'))
  for (let index = 0; index < 2; index += 1) {
    const bill = await say('dosa')
    assert.equal(bill.outcome, 'preview')
    assert.match(bill.text, /kiwi.*wasn.t checked/i)
    assert.deepEqual(bill.orders, [])
    if (!index) assert.equal((await say('yes')).outcome, 'placed')
  }
  assert.equal((await mcp.call('view_cart')).items.length, 1)
})

test('Step D: food never becomes an allergen and declining keeps checkout paused', async (t) => {
  const { say, mcp } = await chatUser(t)
  await say('dosa')
  await say("I'm allergic to kiwi")
  const followUp = await say('dosa')
  assert.match(followUp.text, /kiwi.*continue anyway\?/i)
  assert.doesNotMatch(followUp.text, /dosa/i)
  assert.match((await say('no')).text, /say .continue./i)
  await assert.rejects(mcp.call('preview_order'), { code: 'ALLERGY_UNCONFIRMED' })
  assert.equal((await say('continue')).outcome, 'clarify')
  assert.match((await say('preview my cart')).text, /kiwi.*wasn.t checked/i)
  await assert.rejects(mcp.call('track_order'), { code: 'ORDER_NOT_FOUND' })
})

test('Step D: a spice or heaviness preference does not turn into an allergy', async (t) => {
  const { say, mcp } = await chatUser(t)
  const preference = await say("I can't eat spicy food")
  assert.doesNotMatch(preference.text, /allerg|continue anyway/i)
  assert.equal((await say('dosa')).outcome, 'preview')
  assert.ok((await mcp.call('view_cart')).items.every((item) => item.spice_level <= 2))
  const another = await chatUser(t)
  assert.doesNotMatch((await another.say("I can't eat anything too heavy")).text, /allerg|continue anyway/i)
  assert.equal((await another.say('dosa')).outcome, 'preview')
})

test('Step D: moongfali filters street food and none cannot erase known allergens', async (t) => {
  const { say, mcp } = await chatUser(t)
  await say('mujhe moongfali se allergy hai')
  await say('I have an allergy')
  assert.equal((await say('none')).outcome, 'clarify')
  const food = await say('show me street food')
  assert.equal(food.outcome, 'options')
  assert.ok(food.options.length > 0 && food.options.every(({ id }) => !dishes.find((dish) => dish.id === id).allergens.includes('peanut')))
  await assert.rejects(mcp.call('add_to_cart', { dish_id: menuDish((dish) => dish.veg_type === 'veg' && dish.allergens.includes('peanut')).id }),
    { code: 'UNSAFE_DISH' })
})

test('Step E: greetings and identity leave the exact bill ready for approval', async (t) => {
  const { say, mcp } = await chatUser(t)
  await say('dosa')
  const cart = await mcp.call('view_cart')
  for (const [message, expected] of [['hi', /hi|hello/i], ['thanks', /welcome/i], ['who are you?', /I.m Genie/i],
    ['what can you do?', /find dishes/i]]) {
    const reply = await say(message)
    assert.equal(reply.outcome, 'small_talk')
    assert.match(reply.text, expected)
    assert.deepEqual(reply.calls, [])
    assert.deepEqual(await mcp.call('view_cart'), cart)
  }
  assert.equal((await say('yes!!!')).outcome, 'placed')
})

test('Step E: Hindi-script teekha selects spicy food and checkout replies stay in Hindi', async (t) => {
  const { say, mcp } = await chatUser(t)
  assert.match((await say('कुछ सुझाओ')).text, /\p{Script=Devanagari}/u)
  const bill = await say('कुछ तीखा खाना है')
  assert.equal(bill.outcome, 'preview')
  assert.match(bill.text, /कुल.*हाँ/u)
  assert.ok((await mcp.call('view_cart')).items.every((dish) => dish.spice_level >= 4))
  const order = await say('हाँ')
  assert.equal(order.outcome, 'placed')
  assert.match(order.text, /ऑर्डर/u)
})

test('Step E: Hinglish and Hindi browsing options use the reply language', async (t) => {
  for (const [message, expected] of [['show me dosa options chahiye', /chun lijiye/i], ['show me dosa options चाहिए', /विकल्प/u]]) {
    const { say } = await chatUser(t)
    const reply = await say(message)
    assert.equal(reply.outcome, 'options')
    assert.match(reply.text, expected)
  }
})

test('Step E: an unlisted onion preference offers warned dosa choices without adding one', async (t) => {
  const { say, mcp } = await chatUser(t)
  const reply = await say('dosa without onion')
  assert.equal(reply.outcome, 'options')
  assert.match(reply.text, /menu doesn.t list onion/i)
  assert.ok(reply.options.length && reply.options.every((dish) => /dosa/i.test(dish.name)))
  assert.deepEqual((await mcp.call('view_cart')).items, [])
  const bill = await say('option 1')
  assert.equal(bill.outcome, 'preview')
  assert.match(bill.text, /can.t check for it/i)
})

test('Step E: saying no to an empty cart gives an accurate reply', async (t) => {
  const { say } = await chatUser(t)
  const reply = await say('no')
  assert.equal(reply.outcome, 'declined')
  assert.doesNotMatch(reply.text, /cart is still here/i)
  assert.match(reply.text, /nothing was ordered/i)
})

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

test('a rupee limit after the dish name applies to the whole cart', async (t) => {
  const { mcp, say } = await chatUser(t, { budget: 500 })
  const result = await say('dosa, 100 rupees max')
  assert.ok(result.carts.every(({ total }) => total <= 100))
  assert.ok((await mcp.call('view_cart')).total <= 100)
})

test('an hour delivery limit is not treated as a one-rupee budget', async (t) => {
  const { mcp, say } = await chatUser(t, { budget: 500 })
  const result = await say('order dosa within 1 hour')
  assert.equal(result.outcome, 'preview')
  const cart = await mcp.call('view_cart')
  assert.ok(cart.total > 1 && cart.total <= 500)
  assert.ok(cart.eta_minutes <= 60)
})

test('accepting an exact budget increase previews two portions without placing an order', async (t) => {
  const { mcp, say } = await chatUser(t, { budget: 500 })
  const preview = await say("order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian")
  assert.equal(preview.outcome, 'preview')
  const before = await mcp.call('view_cart')
  const newTotal = before.total * 2
  assert.ok(before.total <= 300 && newTotal > 300)
  const offer = await say('make it two')
  assert.match(offer.text, new RegExp(`₹${newTotal}`))
  assert.match(offer.text, /₹300/)
  assert.match(offer.text, /raise.*(?:budget|limit).*\?/i)
  assert.deepEqual(await mcp.call('view_cart'), before)

  const next = await say('yes')
  assert.equal(next.outcome, 'preview')
  assert.equal(next.orders.length, 0)
  const after = await mcp.call('view_cart')
  assert.equal(after.total, newTotal)
  assert.equal(after.items[0].quantity, 2)
  await assert.rejects(mcp.call('track_order'), { code: 'ORDER_NOT_FOUND' })
  await assert.rejects(mcp.call('add_to_cart', { dish_id: after.items[0].id }), (error) =>
    error.code === 'OVER_BUDGET' && error.message.includes(`₹${newTotal + before.total}`) && error.message.includes(`₹${newTotal}`))
})

for (const quantity of [6, 25]) {
  test(`a change to ${quantity} dosas asks to raise the default budget before changing the cart`, async (t) => {
    const { mcp, say } = await chatUser(t, { budget: 500 })
    assert.equal((await say('dosa')).outcome, 'preview')
    const before = await mcp.call('view_cart')
    const total = before.total * quantity
    assert.ok(total > 500)
    const offer = await say(`make it ${quantity}`)
    assert.ok(offer.text.includes(`₹${total.toLocaleString('en-IN')}`))
    assert.match(offer.text, /₹500/)
    assert.match(offer.text, /raise.*(?:budget|limit).*\?/i)
    assert.deepEqual(await mcp.call('view_cart'), before)
    const accepted = await say('yes')
    assert.equal(accepted.outcome, 'preview')
    assert.equal(accepted.orders.length, 0)
    const cart = await mcp.call('view_cart')
    assert.equal(cart.total, total)
    assert.equal(cart.items[0].quantity, quantity)
  })
}

test('MCP requires a second approval above the profile budget even under ₹2,000', async (t) => {
  const { mcp } = await chatUser(t, { budget: 500 })
  const dish = menuDish((item) => item.veg_type === 'veg' && item.price > 200 && item.price < 500)
  const cart = await mcp.call('add_to_cart', { dish_id: dish.id, quantity: 3, max_total: 5000 })
  assert.ok(cart.total > 500 && cart.total < 2000)
  const preview = await mcp.call('preview_order')
  const first = await mcp.call('place_order', { confirmation_id: preview.confirmation_id })
  assert.equal(first.status, 'RECONFIRMATION_REQUIRED')
  assert.equal(preview.requires_second_confirmation, true)
  await assert.rejects(mcp.call('track_order'), { code: 'ORDER_NOT_FOUND' })
  await assert.rejects(mcp.call('place_order', { confirmation_id: preview.confirmation_id }), { code: 'INVALID_CONFIRMATION' })
  const order = await mcp.call('place_order', { confirmation_id: first.confirmation_id })
  assert.equal(order.status, 'PLACED')
  assert.equal(order.total, cart.total)
})

test('“sure” approves an open bill', async (t) => {
  const { mcp, say } = await chatUser(t)
  assert.equal((await say('dosa')).outcome, 'preview')
  const cart = await mcp.call('view_cart')
  const order = await say('sure')
  assert.equal(order.outcome, 'placed')
  assert.equal(order.orders.length, 1)
  assert.equal(order.orders[0].total, cart.total)
})

test('“hmm” repeats the same bill without consuming or renewing it', async (t) => {
  const { mcp, say } = await chatUser(t)
  assert.equal((await say('dosa')).outcome, 'preview')
  const cart = await mcp.call('view_cart')
  const reminder = await say('hmm')
  assert.ok(reminder.text.includes(`₹${cart.total.toLocaleString('en-IN')}`))
  assert.match(reminder.text, /(?:place|order).*\?/i)
  assert.ok(!reminder.calls.includes('preview_order') && !reminder.calls.includes('place_order'))
  await assert.rejects(mcp.call('track_order'), { code: 'ORDER_NOT_FOUND' })
  assert.equal((await say('yes')).outcome, 'placed')
})

test('“yes but make it two” edits the cart and requires approval of the new bill', async (t) => {
  const { mcp, say } = await chatUser(t, { budget: 1500 })
  assert.equal((await say('dosa')).outcome, 'preview')
  const previous = await mcp.call('view_cart')
  const changed = await say('yes but make it two')
  assert.equal(changed.outcome, 'preview')
  assert.ok(!changed.calls.includes('place_order'))
  await assert.rejects(mcp.call('track_order'), { code: 'ORDER_NOT_FOUND' })
  const cart = await mcp.call('view_cart')
  assert.equal(cart.items[0].quantity, 2)
  assert.equal(cart.total, 2 * previous.total)
  assert.equal((await say('yes')).outcome, 'placed')
})

test('an expired bill gets a fresh preview and needs a new yes', async (t) => {
  const { mcp, say } = await chatUser(t)
  assert.equal((await say('dosa')).outcome, 'preview')
  const cart = await mcp.call('view_cart')
  clock += 120001
  const fresh = await say('yes')
  assert.equal(fresh.outcome, 'preview')
  assert.match(fresh.text, /expired|fresh|new bill/i)
  assert.ok(fresh.text.includes(`₹${cart.total.toLocaleString('en-IN')}`))
  assert.equal(fresh.orders.length, 0)
  await assert.rejects(mcp.call('track_order'), { code: 'ORDER_NOT_FOUND' })
  assert.equal((await say('yes')).outcome, 'placed')
})

test('approval of a bill from before an MCP edit only displays the updated cart', async (t) => {
  const { mcp, say } = await chatUser(t, { budget: 1500 })
  assert.equal((await say('dosa')).outcome, 'preview')
  const before = await mcp.call('view_cart')
  await mcp.call('add_to_cart', { dish_id: before.items[0].id, quantity: 2, mode: 'set' })
  const fresh = await say('yes')
  assert.equal(fresh.outcome, 'preview')
  assert.equal(fresh.carts.at(-1).items[0].quantity, 2)
  assert.equal(fresh.orders.length, 0)
  await assert.rejects(mcp.call('track_order'), { code: 'ORDER_NOT_FOUND' })
  assert.equal((await say('yes')).orders[0].total, before.total * 2)
})

test('“nope” discards the bill and later approval cannot place it', async (t) => {
  const { mcp, say } = await chatUser(t)
  assert.equal((await say('dosa')).outcome, 'preview')
  assert.equal((await say('nope')).outcome, 'declined')
  assert.ok(!(await say('yes')).calls.includes('place_order'))
  await assert.rejects(mcp.call('track_order'), { code: 'ORDER_NOT_FOUND' })
})

for (const message of ["I don't want spicy food", 'something non-spicy']) {
  test(`a mild dish for “${message}”`, async (t) => {
    const { mcp, say } = await chatUser(t)
    assert.equal((await say(message)).outcome, 'preview')
    const { items } = await mcp.call('view_cart')
    assert.equal(items.length, 1)
    assert.ok([1, 2].includes(items[0].spice_level), `Got spice level ${items[0].spice_level}`)
  })
}

test('“make it spicier” preserves the quantity and increases the spice or explains why it cannot', async (t) => {
  const { mcp, say } = await chatUser(t, { budget: 1500 })
  assert.equal((await say('dosa')).outcome, 'preview')
  assert.equal((await say('make it two')).outcome, 'preview')
  const [before] = (await mcp.call('view_cart')).items
  const result = await say('make it spicier')
  const { items } = await mcp.call('view_cart')
  assert.equal(items.length, 1)
  assert.equal(items[0].quantity, before.quantity)
  if (result.outcome === 'preview') {
    assert.notEqual(items[0].id, before.id)
    assert.ok(items[0].spice_level > before.spice_level)
  } else {
    assert.equal(items[0].id, before.id)
    assert.match(result.text, /(?:couldn’t|can't|already|no).*spic/i)
  }
  await assert.rejects(mcp.call('track_order'), { code: 'ORDER_NOT_FOUND' })
})

test('“I want 2 dosas” previews two portions of dosa', async (t) => {
  const { mcp, say } = await chatUser(t, { budget: 1000 })
  assert.equal((await say('I want 2 dosas')).outcome, 'preview')
  const { items } = await mcp.call('view_cart')
  assert.equal(items.length, 1)
  assert.match(items[0].name, /dosa/i)
  assert.equal(items[0].quantity, 2)
})

test('“vegan dinner” excludes dairy and egg and explains the honey data gap', async (t) => {
  const { mcp, say } = await chatUser(t, { diet: 'nonveg' })
  const result = await say('vegan dinner')
  assert.equal(result.outcome, 'preview')
  const { items } = await mcp.call('view_cart')
  assert.ok(items.length > 0)
  assert.ok(items.every((item) => item.veg_type === 'veg' && !item.allergens.some((allergen) => ['dairy', 'egg'].includes(allergen))))
  assert.match(result.text, /(?:can’t|cannot|don’t).*(?:check|verify|say).*honey/i)
})

test('“cancel it” after placing an order cancels that order', async (t) => {
  const { mcp, say } = await chatUser(t)
  assert.equal((await say('dosa')).outcome, 'preview')
  const order = await say('yes')
  assert.equal(order.outcome, 'placed')
  const result = await say('cancel it')
  assert.equal(result.outcome, 'cancelled')
  assert.equal((await mcp.call('track_order', { order_id: order.orders[0].order_id })).status, 'CANCELLED')
})

test('“cancel it” at an open bill drops the approval and leaves the cart', async (t) => {
  const { mcp, say } = await chatUser(t)
  assert.equal((await say('dosa')).outcome, 'preview')
  const cart = await mcp.call('view_cart')
  const result = await say('cancel it')
  assert.equal(result.outcome, 'declined')
  assert.ok(!result.calls.includes('cancel_order'))
  assert.deepEqual(await mcp.call('view_cart'), cart)
  assert.ok(!(await say('yes')).calls.includes('place_order'))
  await assert.rejects(mcp.call('track_order'), { code: 'ORDER_NOT_FOUND' })
})

test('“empty my cart” removes every line and drops the bill', async (t) => {
  const { mcp, say } = await chatUser(t, { budget: 1500 })
  assert.equal((await say('dosa')).outcome, 'preview')
  const [first] = (await mcp.call('view_cart')).items
  const second = menuDish((item) => item.id !== first.id && item.veg_type === 'veg')
  await mcp.call('add_to_cart', { dish_id: second.id })
  assert.equal((await say('preview my cart')).outcome, 'preview')
  assert.equal((await say('empty my cart')).outcome, 'cart')
  assert.deepEqual((await mcp.call('view_cart')).items, [])
  assert.ok(!(await say('yes')).calls.includes('place_order'))
})

test('a two-dish request keeps both quantities or asks about the second dish', async (t) => {
  const { mcp, say } = await chatUser(t, { budget: 1000 })
  const result = await say('order 2 dosas and 1 vada pav')
  const { items } = await mcp.call('view_cart')
  if (result.outcome === 'preview') {
    assert.equal(items.length, 2)
    assert.equal(items.find((item) => /dosa/i.test(item.name))?.quantity, 2)
    assert.equal(items.find((item) => /vada pav/i.test(item.name))?.quantity, 1)
  } else {
    assert.equal(result.outcome, 'clarify')
    assert.match(result.text, /vada pav/i)
    assert.equal(result.text.split('?').length - 1, 1)
    assert.deepEqual(items, [])
  }
  await assert.rejects(mcp.call('track_order'), { code: 'ORDER_NOT_FOUND' })
})

test('swapping the paneer for something less spicy presents a milder bill', async (t) => {
  const { mcp, say } = await chatUser(t, { budget: 1000 })
  assert.equal((await say('paneer')).outcome, 'preview')
  const [before] = (await mcp.call('view_cart')).items
  const result = await say('swap the paneer for something less spicy')
  assert.equal(result.outcome, 'preview')
  const { items } = await mcp.call('view_cart')
  assert.equal(items.length, 1)
  assert.ok(items[0].spice_level < before.spice_level)
  assert.equal(items[0].quantity, before.quantity)
})

test('an unlabelled onion request is explained before any dish is added', async (t) => {
  const { mcp, say } = await chatUser(t)
  const result = await say('paneer without onion')
  assert.match(result.text, /(?:can’t|cannot|don’t|doesn’t).*onion/i)
  assert.ok(!result.calls.includes('add_to_cart'))
  assert.deepEqual((await mcp.call('view_cart')).items, [])
})

test('a different unlabelled ingredient is not silently ignored', async (t) => {
  const { mcp, say } = await chatUser(t)
  const result = await say('dosa without tomato under ₹300')
  assert.match(result.text, /(?:can’t|cannot|don’t|doesn’t).*tomato/i)
  assert.ok(!result.calls.includes('add_to_cart'))
  assert.deepEqual((await mcp.call('view_cart')).items, [])
})


test('browsing streams up to three rated dishes and “the second one” only previews that dish', async (t) => {
  const { say, mcp } = await chatUser(t)
  const browse = await say('show me dosa options')
  assert.equal(browse.outcome, 'options')
  assert.ok(browse.options.length >= 2 && browse.options.length <= 3)
  assert.equal(new Set(browse.options.map((dish) => dish.id)).size, browse.options.length)
  for (const dish of browse.options) {
    assert.match(dish.name, /dosa/i)
    assert.ok(dish.restaurant && dish.total > 0 && dish.eta > 0 && dish.rating > 0 && dish.rating <= 5)
  }
  assert.deepEqual((await mcp.call('view_cart')).items, [])
  assert.ok(!browse.calls.includes('add_to_cart'))
  const selection = await say('the second one')
  assert.equal(selection.outcome, 'preview')
  assert.deepEqual((await mcp.call('view_cart')).items.map(({ id, quantity }) => [id, quantity]), [[browse.options[1].id, 1]])
  assert.ok(!selection.calls.includes('place_order'))
})

test('browsing wording covers comparisons and accepts a number, Hinglish, or a shown name', async (t) => {
  for (const [query, select, index] of [
    ['what about dosa?', () => '1', 0],
    ['suggest dosa', () => 'doosra wala', 1],
    ['which dosa is available?', (items) => items[0].name, 0],
    ['dosa options kya hai?', () => '2', 1],
  ]) {
    const { say, mcp } = await chatUser(t)
    const browse = await say(query)
    assert.equal(browse.outcome, 'options', query)
    assert.deepEqual((await mcp.call('view_cart')).items, [])
    assert.equal((await say(select(browse.options))).outcome, 'preview', query)
    assert.deepEqual((await mcp.call('view_cart')).items.map(({ id }) => id), [browse.options[index].id])
  }
})

test('direct requests and a plain dish name still preview a bill', async (t) => {
  for (const query of ['order dosa', 'get me a dosa', 'I want a dosa', 'dosa']) {
    const { say } = await chatUser(t)
    const result = await say(query)
    assert.equal(result.outcome, 'preview', query)
    assert.ok(!result.calls.includes('place_order'))
  }
})

test('a browsing confirmation does not order an open bill and stale options cannot change an edited cart', async (t) => {
  const { say, mcp } = await chatUser(t, { budget: 1000 })
  const bill = await say('dosa')
  assert.equal(bill.outcome, 'preview')
  const browse = await say('show me dosa options')
  assert.equal(browse.outcome, 'options')
  const confirmation = await say('yes')
  assert.equal(confirmation.outcome, 'options')
  assert.ok(!confirmation.calls.includes('place_order'))
  const { items } = await mcp.call('view_cart')
  await mcp.call('add_to_cart', { dish_id: items[0].id, quantity: 0, mode: 'set' })
  const stale = await say('the second one')
  assert.equal(stale.outcome, 'clarify')
  assert.deepEqual((await mcp.call('view_cart')).items, [])
})
