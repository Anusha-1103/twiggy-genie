import assert from 'node:assert/strict'
import test from 'node:test'
import { setupVoice } from '../public/voice.js'

function control(value = '') {
  const events = new Map()
  return {
    value, hidden: true, checked: false, maxLength: 2000, attributes: {},
    setAttribute(name, value) { this.attributes[name] = value }, focus() { this.focused = true },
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

test('recognition appends English dictation and recovers from microphone denial', () => {
  let recognition
  let starts = 0
  class Recognition {
    constructor() { recognition = this }
    start() { starts += 1 }
  }
  const mic = control()
  const box = control('Chinese')
  const status = control()
  setupVoice({ mic, box, lang: control('en-IN'), dictation: control(), status, read: control(), readLabel: control(), Recognition })
  mic.emit('click')
  assert.equal(recognition.lang, 'en-IN')
  assert.equal(mic.attributes['aria-pressed'], 'true')
  recognition.onerror({ error: 'not-allowed' })
  recognition.onend()
  assert.match(status.textContent, /permission is off/)
  assert.equal(mic.attributes['aria-pressed'], 'false')
  mic.emit('click')
  recognition.onresult({ results: [[{ transcript: 'under 300' }]] })
  assert.equal(starts, 2)
  assert.equal(box.value, 'Chinese under 300')
})

test('a browser that exposes disabled recognition still supports typing and opt-in speech', () => {
  class Recognition { constructor() { throw new Error('Recognition disabled') } }
  class Utterance {}
  const dictation = control()
  const readLabel = control()
  const box = control('my draft')
  setupVoice({ mic: control(), box, lang: control('en-IN'), dictation, status: control(), read: control(), readLabel,
    Recognition, synthesizer: { cancel() {}, speak() {} }, Utterance })
  assert.equal(dictation.hidden, true)
  assert.equal(readLabel.hidden, false)
  assert.equal(box.value, 'my draft')
})

test('speech errors give separate feedback and leave the completed chat turn intact', () => {
  class Utterance {}
  const read = control()
  const status = control()
  let queued
  let cancellations = 0
  const synthesizer = {
    cancel() { cancellations += 1 },
    speak(utterance) { queued = utterance },
  }
  const speak = setupVoice({ mic: control(), box: control(), lang: control(), dictation: control(), read,
    status, readLabel: control(), Recognition: null, synthesizer, Utterance })
  read.checked = true
  speak('Your order was placed.')
  queued.onerror({ error: 'voice-unavailable' })
  assert.match(status.textContent, /couldn’t read.*reply/)
  read.checked = false
  read.emit('change')
  assert.equal(cancellations, 2)
  synthesizer.speak = () => { throw new Error('Synthesis disabled') }
  read.checked = true
  assert.doesNotThrow(() => speak('Your order was placed.'))
})
