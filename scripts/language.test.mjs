import assert from 'node:assert/strict'
import test from 'node:test'
import { readAllergens } from '../src/language.mjs'
import * as language from '../src/language.mjs'

const replyCases = {
  yes: ['yes', 'yes, go ahead', 'yeah', 'yep', 'ok', 'okay', 'sure', 'confirm', 'place it', 'place the order',
    'haan', 'haan ji', 'kar do', 'हाँ', ' Yes! ', 'yes please'],
  no: ['no', 'no thanks', 'nope', 'not now', "don't order", 'nahi', 'rehne do', 'नहीं'],
  other: ['yes but make it two', 'sure, what else do you have?', 'ok show me pizza', 'is it ok for peanuts?', 'not sure',
    'User: yes', 'sure?', 'yes, and cancel it'],
}

for (const [reply, messages] of Object.entries(replyCases)) {
  test(`checkout only treats full messages as ${reply}`, () => {
    for (const message of messages) assert.equal(language.readReply(message), reply, message)
  })
}

test('Step E: everyday affirmatives only count when they fill the whole message', () => {
  for (const message of ['yup', 'go ahead', 'yes do it', 'theek hai', 'haan kar do', 'yes!!!!!!!']) {
    assert.equal(language.readReply(message), 'yes', message)
  }
  for (const message of ['yes but make it two', 'yup, swap it', 'go ahead and cancel', 'theek hai pizza dikhao']) {
    assert.equal(language.readReply(message), 'other', message)
  }
})

for (const [text, budget, minutes] of [
  ['under ₹300 in 30 minutes', 300, 30],
  ['less than 200 rupees', 200, undefined],
  ['100 rupees max', 100, undefined],
  ['not more than Rs. 1,500', 1500, undefined],
  ['100 ke andar', 100, undefined],
  ['200 se kam', 200, undefined],
  ['₹300 tak', 300, undefined],
  ['within 1 hour', undefined, 60],
  ['in half an hour', undefined, 30],
  ['within 30 min', undefined, 30],
  ['order 2 dosas', undefined, undefined],
  ['within 30min', undefined, 30],
  ['within 1 hour 30 minutes and under ₹250.50', 250.5, 90],
  ['under ₹300, budget is ₹500', 300, undefined],
]) {
  test(`budget and delivery time: ${text}`, () => {
    assert.equal(language.readBudget(text), budget)
    assert.equal(language.readMaxMinutes(text), minutes)
  })
}

for (const [text, known, unknown = []] of [
  ['no peanuts', ['peanut']],
  ['I have a peanut allergy', ['peanut']],
  ["I can't eat dairy", ['dairy']],
  ["I'm allergic to peanuts, dairy and egg", ['peanut', 'dairy', 'egg']],
  ['I have peanut and dairy allergies', ['peanut', 'dairy']],
  ['lactose intolerant', ['dairy']],
  ['nut-free please', ['peanut', 'tree_nut']],
  ['mujhe peanut se allergy hai', ['peanut']],
  ['mujhe moongfali se allergy hai', ['peanut']],
  ['mujhe मूंगफली se allergy hai', ['peanut']],
  ["I'm allergic to दूध", ['dairy']],
  ["I can't eat anda", ['egg']],
  ["I can't eat अंडा", ['egg']],
  ['doodh nahi chalega', ['dairy']],
  ["I'm allergic to kiwi", [], ['kiwi']],
  ["I'm not allergic to dairy", []],
  ['egg fried rice please', []],
  ['paneer without onion', []],
  ['no peanuts and kiwi', ['peanut'], ['kiwi']],
  ['I am allergic to fish', ['fish']],
  ["I'm not allergic to dairy but I am allergic to peanuts.", ['peanut']],
  ['avoid dairy & egg', ['dairy', 'egg']],
  ["I can't have dairy", ['dairy']],
]) {
  test(`readAllergens: ${text}`, () => assert.deepEqual(readAllergens(text), { known, unknown }))
}
