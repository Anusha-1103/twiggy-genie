export function setupVoice({ mic, box, lang, dictation, read, readLabel, status,
  Recognition = globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition,
  synthesizer = globalThis.speechSynthesis, Utterance = globalThis.SpeechSynthesisUtterance,
}) {
  let listening = false
  if (Recognition) {
    const recognition = new Recognition()
    dictation.hidden = false
    recognition.interimResults = false
    recognition.onresult = (event) => {
      const words = event.results[event.resultIndex ?? 0][0].transcript.trim()
      if (!words) return
      box.value = [box.value.trim(), words].filter(Boolean).join(' ').slice(0, box.maxLength)
      status.textContent = 'Voice draft ready. Check it before sending.'
      box.focus()
    }
    recognition.onerror = (event) => {
      status.textContent = event.error === 'not-allowed'
        ? 'Microphone permission is off. You can type your message.'
        : 'Voice input stopped. Try again or type your message.'
    }
    recognition.onend = () => {
      listening = false
      mic.setAttribute('aria-pressed', 'false')
      if (status.textContent === 'Listening…') status.textContent = 'No speech received. Try again or type your message.'
    }
    mic.addEventListener('click', () => {
      if (listening) return recognition.stop()
      try {
        recognition.lang = lang.value
        recognition.start()
        listening = true
        mic.setAttribute('aria-pressed', 'true')
        status.textContent = 'Listening…'
      } catch {
        status.textContent = 'Voice input is unavailable. You can type your message.'
      }
    })
  }
  if (!synthesizer || !Utterance) return () => {}
  readLabel.hidden = false
  read.addEventListener('change', () => { if (!read.checked) synthesizer.cancel() })
  return (text) => {
    if (!read.checked || !text) return
    synthesizer.cancel()
    const utterance = new Utterance(text)
    utterance.lang = /[\u0900-\u097f]/.test(text) ? 'hi-IN' : 'en-IN'
    synthesizer.speak(utterance)
  }
}
