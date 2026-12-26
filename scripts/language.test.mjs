import assert from 'node:assert/strict'
import test from 'node:test'
import { readAllergens } from '../src/language.mjs'

for (const [text, known, unknown = []] of [
  ['no peanuts', ['peanut']],
  ['I have a peanut allergy', ['peanut']],
  ["I can't eat dairy", ['dairy']],
  ["I'm allergic to peanuts, dairy and egg", ['peanut', 'dairy', 'egg']],
  ['I have peanut and dairy allergies', ['peanut', 'dairy']],
  ['lactose intolerant', ['dairy']],
  ['nut-free please', ['peanut', 'tree_nut']],
  ['mujhe peanut se allergy hai', ['peanut']],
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
