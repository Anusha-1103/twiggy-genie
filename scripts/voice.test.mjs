import assert from 'node:assert/strict'
import test from 'node:test'
import { setupVoice } from '../public/voice.js'

function control(value = '') {
  const events = new Map()
  return {
    value, hidden: true, checked: false, maxLength: 2000,
    setAttribute() {}, focus() { this.focused = true },
    addEventListener(name, listener) { events.set(name, listener) },
    emit(name) { events.get(name)?.() },
  }
}

test('dictation in Hindi inserts even an approval word as a draft only', () => {
  let recognition
  class Recognition {
    constructor() { recognition = this }
    start() {}
  }
  const mic = control()
  const box = control()
  const lang = control('hi-IN')
  const dictation = control()
  setupVoice({ mic, box, lang, dictation, status: control(), read: control(), readLabel: control(), Recognition })
  assert.equal(dictation.hidden, false)
  mic.emit('click')
  assert.equal(recognition.lang, 'hi-IN')
  recognition.onresult({ results: [[{ transcript: 'हाँ' }]] })
  assert.equal(box.value, 'हाँ')
  assert.equal(box.focused, true)
})

test('spoken replies are opt-in and unsupported controls stay hidden', () => {
  const heard = []
  class Utterance { constructor(text) { this.text = text } }
  const read = control()
  const dictation = control()
  const speak = setupVoice({ mic: control(), box: control(), lang: control(), dictation, read,
    status: control(), readLabel: control(), Recognition: null, synthesizer: { cancel() {}, speak: (item) => heard.push(item) }, Utterance })
  assert.equal(dictation.hidden, true)
  speak('Order placed')
  assert.deepEqual(heard, [])
  read.checked = true
  speak('आपका ऑर्डर हो गया')
  assert.equal(heard[0].lang, 'hi-IN')
})
