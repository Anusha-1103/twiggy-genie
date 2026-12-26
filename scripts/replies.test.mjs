import assert from 'node:assert/strict'
import test, { before, after } from 'node:test'
import { startServer } from '../src/server.mjs'

let app
before(async () => { app = await startServer({ port: 0, dbPath: ':memory:', planner: {} }) })
after(async () => { await app.close() })

async function conversation() {
  const response = await fetch(app.url + '/api/eval/token', { method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ diet: 'veg', budget: 600, allergens: [], city: 'Bengaluru' }) })
  const { token } = await response.json()
  const req = (path, body) => fetch(app.url + path, { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) })
  return {
    async say(message) {
      const response = await req('/api/chat', { message })
      assert.equal(response.status, 200)
      const events = (await response.text()).trim().split('\n\n').map((frame) => {
        const [event, data] = frame.split('\n')
        return { name: event.slice(7), data: JSON.parse(data.slice(6)) }
      })
      return { outcome: events.find(({ name }) => name === 'done')?.data.outcome,
        text: events.filter(({ name }) => name === 'delta').map(({ data }) => data.text).join(''),
        suggestions: events.find(({ name }) => name === 'suggestions')?.data.items }
    },
    async cart() { return (await req('/api/commerce/view_cart', {})).json() },
  }
}

test('a Hinglish request and a Hindi-script request get replies in the appropriate language', async () => {
  const { say } = await conversation()
  assert.match((await say('kuch teekha khana hai, 300 ke andar')).text, /\b(?:chahiye|chun|kaisa|mein|aap|chalega)\b/i)
  assert.match((await say('कुछ तीखा खाना है')).text, /\p{Script=Devanagari}/u)
})

test('small talk and factual questions leave the exact open bill usable', async () => {
  const { say, cart } = await conversation()
  assert.equal((await say('dosa')).outcome, 'preview')
  const before = await cart()
  assert.match((await say('thanks')).text, /welcome|happy to help/i)
  assert.match((await say('does it have dairy?')).text, /menu|dairy/i)
  assert.deepEqual(await cart(), before)
  assert.equal((await say('yes')).outcome, 'placed')
})

test('two unclear messages return three clickable examples without adding anything', async () => {
  const { say, cart } = await conversation()
  assert.equal((await say('something nice')).outcome, 'clarify')
  const second = await say('not sure at all')
  assert.equal(second.outcome, 'clarify')
  assert.equal(second.suggestions?.length, 3)
  assert.equal((await cart()).items.length, 0)
})

test('every language previews the dishes, quantity, total, ETA and a separate affirmative reply', async () => {
  for (const [first, approval] of [['dosa', /yes/i], ['dosa chahiye', /haan/i], ['dosa चाहिए', /हाँ/u]]) {
    const { say, cart } = await conversation()
    const bill = await say(first)
    const snapshot = await cart()
    assert.equal(bill.outcome, 'preview')
    assert.ok(bill.text.includes(snapshot.items[0].name))
    assert.match(bill.text, /1 ×/)
    assert.ok(bill.text.includes(`₹${snapshot.total}`))
    assert.ok(bill.text.includes(String(snapshot.eta_minutes)))
    assert.match(bill.text, approval)
  }
})
