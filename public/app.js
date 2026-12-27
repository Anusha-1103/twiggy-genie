import { setupVoice } from './voice.js'

const byId = (id) => document.getElementById(id)
const form = byId('composer')
const messages = byId('messages')
const box = byId('message')
const dialog = byId('account-dialog')
const authForm = byId('auth-form')
const deleteForm = byId('delete-account-form')
const profileForm = byId('edit-profile-form')
let activeProfile
let token = sessionStorage.getItem('twiggy-token')
let guest = sessionStorage.getItem('twiggy-guest') !== 'false'
let mode = 'signup'
let busy = false
let coordinates
let orderStream
let orderElement
let openOrderId
let action
let choiceButtons = []
let cartVersion
let cartChanging = false
let cartControls = []
let transcript = []
const transcriptKey = 'twiggy-transcript'
const toolLabels = {
  view_cart: 'Checking your cart', search_restaurants: 'Finding restaurants', get_menu: 'Reading the menu',
  add_to_cart: 'Updating your cart', preview_order: 'Preparing your bill', place_order: 'Placing your order',
  track_order: 'Checking your order status', cancel_order: 'Cancelling your order',
}

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

async function request(path, { method = 'GET', body, signal } = {}) {
  const response = await fetch(path, {
    method, signal, headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!response.ok) {
    const details = await response.json().catch(() => ({}))
    throw Object.assign(new Error(details.message ?? 'Twiggy is temporarily unavailable.'), { status: response.status })
  }
  return response
}

function useToken(value, isGuest) {
  token = value
  guest = isGuest
  if (token) {
    sessionStorage.setItem('twiggy-token', token)
    sessionStorage.setItem('twiggy-guest', String(guest))
  } else {
    sessionStorage.removeItem('twiggy-token')
    sessionStorage.removeItem('twiggy-guest')
    sessionStorage.removeItem(transcriptKey)
  }
}

async function refresh() {
  if (!token) return
  const profile = activeProfile = await (await request('/api/profile')).json()
  const city = profile.city
  byId('city-label').textContent = city
  byId('account-city').textContent = city
  byId('account-label').textContent = guest ? 'Demo profile' : 'My account'
  byId('profile-details').textContent = [
    `${city}${profile.address ? ` · ${profile.address}` : ''}`,
    `${profile.diet} · Default budget ₹${profile.budget.toLocaleString('en-IN')}`,
    profile.allergens.length ? `Allergens to avoid · ${profile.allergens.join(', ')}` : 'No allergens entered',
  ].join('\n')
  const cart = await (await request('/api/commerce/view_cart', { method: 'POST', body: {} })).json()
  renderCart(cart)
}

function renderCart(cart) {
  if (cartVersion !== cart.version) {
    if (action) action.disabled = true
    cartVersion = cart.version
  }
  const count = cart.items.reduce((sum, item) => sum + item.quantity, 0)
  byId('cart-count').textContent = `${count} ${count === 1 ? 'item' : 'items'}`
  byId('mobile-count').textContent = count
  byId('cart-eta').textContent = count ? `Estimated delivery · ${cart.eta_minutes} min` : ''
  byId('total').textContent = `₹${cart.total.toLocaleString('en-IN')}`
  byId('review').disabled = busy || !count
  const panel = byId('cart-items')
  panel.replaceChildren()
  cartControls = []
  if (!count) {
    const empty = element('div', 'cart-empty')
    const icon = element('span', '', '🛍')
    icon.setAttribute('aria-hidden', 'true')
    empty.append(icon, element('strong', '', 'Your cart is empty'), element('p', '', 'Dishes will appear here as Genie adds them.'))
    panel.append(empty)
  }
  for (const item of cart.items) {
    const line = element('div', 'cart-line')
    const controls = element('div', 'quantity-controls')
    for (const [label, description, quantity] of [
      ['−', `Decrease quantity of ${item.name}`, item.quantity - 1],
      ['+', `Increase quantity of ${item.name}`, item.quantity + 1],
      ['Remove', `Remove ${item.name}`, 0],
    ]) {
      const button = element('button', 'cart-remove', label)
      button.type = 'button'
      button.setAttribute('aria-label', description)
      button.disabled = busy || cartChanging || quantity > 30
      button.addEventListener('click', () => void changeQuantity(item.id, quantity))
      cartControls.push({ button, capped: quantity > 30 })
      controls.append(button)
    }
    line.append(element('strong', '', `${item.quantity} × ${item.name}`),
      element('span', '', `₹${item.line_total.toLocaleString('en-IN')}`), element('small', '', item.restaurant_name), controls)
    panel.append(line)
  }
}

function syncControls() {
  const locked = busy || cartChanging
  for (const name of ['send', 'new-chat', 'account']) byId(name).disabled = locked
  byId('review').disabled = locked || Number(byId('mobile-count').textContent) === 0
  for (const { button, capped } of cartControls) button.disabled = locked || capped
}

async function changeQuantity(dishId, quantity) {
  if (busy || cartChanging || !token) return
  cartChanging = true
  syncControls()
  const status = byId('cart-status')
  let changed = false
  status.textContent = 'Updating your cart…'
  try {
    const cart = await (await request('/api/commerce/add_to_cart', { method: 'POST', body: {
      dish_id: dishId, mode: 'set', quantity,
    } })).json()
    renderCart(cart)
    changed = true
    status.textContent = cart.items.length ? 'Cart updated. Review it for a fresh bill.' : 'Cart updated. Ask Genie to find another dish.'
  } catch (error) {
    status.textContent = error instanceof TypeError ? 'The connection dropped. Review your cart before trying again.' : error.message
    await refresh().catch(() => {})
  } finally {
    cartChanging = false
    syncControls()
    if (changed) {
      if (!byId('review').disabled) byId('review').focus()
      else if (cartPanel.classList.contains('open')) byId('close-cart').focus()
      else box.focus()
    }
  }
}

function restoreTranscript() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(transcriptKey) ?? '[]')
    if (!Array.isArray(saved)) return
    transcript = saved.filter((turn) => typeof turn?.user === 'string' && typeof turn?.reply === 'string').slice(-40)
  } catch { return }
  for (const turn of transcript) {
    const user = element('article', 'message user')
    const genie = element('article', 'message assistant')
    user.append(element('p', '', turn.user))
    genie.append(element('span', 'message-label', '✦ Genie'), element('p', '', turn.reply))
    messages.append(user, genie)
  }
  if (transcript.length) byId('welcome').hidden = true
}

async function readEvents(response, handle) {
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += value
      let boundary
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const event = buffer.slice(0, boundary)
        buffer = buffer.slice(boundary + 2)
        const name = event.match(/^event: (.+)$/m)?.[1]
        const data = event.match(/^data: (.+)$/m)?.[1]
        if (name && data) handle(name, JSON.parse(data))
      }
    }
  } finally {
    reader.releaseLock()
  }
}

function renderOrder(order) {
  if (orderElement) orderElement.textContent = `Order ${order.order_id.slice(0, 8)} · ${order.status.replaceAll('_', ' ').toLowerCase()}${order.address ? ` · Deliver to ${order.address}` : ''}`
}

function trackOrder(order, parent) {
  if (openOrderId === order.order_id) return renderOrder(order)
  orderStream?.abort()
  openOrderId = order.order_id
  orderElement = element('div', 'order-card')
  parent.append(orderElement)
  renderOrder(order)
  if (['DELIVERED', 'CANCELLED'].includes(order.status)) return
  orderStream = new AbortController()
  const signal = orderStream.signal
  request(`/api/orders/${encodeURIComponent(order.order_id)}/events`, { signal })
    .then((response) => readEvents(response, (name, data) => {
      if (name === 'order' && openOrderId === data.order_id) renderOrder(data)
    })).catch(() => {})
}

async function startGuest() {
  try {
    const result = await (await request('/api/eval/token', { method: 'POST', body: {
      diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500,
    } })).json()
    useToken(result.token, true)
    await refresh()
  } catch {
    dialog.showModal()
    throw new Error('Sign up or log in to start a cart.')
  }
}

async function send(text, displayText = text) {
  if (busy || cartChanging || !text.trim()) return
  busy = true
  const previousAction = action?.disabled ? undefined : action
  const previousVersion = cartVersion
  if (action) action.disabled = true
  for (const button of choiceButtons) button.disabled = true
  choiceButtons = []
  syncControls()
  byId('chat-status').textContent = 'Genie is working. You can draft your next message.'
  byId('cart-status').textContent = ''
  byId('reply-announcement').textContent = ''
  byId('welcome').hidden = true
  box.value = ''
  const user = element('article', 'message user')
  user.append(element('p', '', displayText))
  const genie = element('article', 'message assistant')
  const activity = element('details', 'tool-activity')
  activity.hidden = true
  const activityLabel = element('summary', '', 'Tool activity')
  const trace = element('div', 'trace')
  const reply = element('p', '', 'Thinking…')
  activity.append(activityLabel, trace)
  genie.append(element('span', 'message-label', '✦ Genie'), reply, activity)
  messages.append(user, genie)
  const scroll = () => { byId('chat-scroll').scrollTop = byId('chat-scroll').scrollHeight }
  let streamed = false
  let outcome
  scroll()
  try {
    if (!token) await startGuest()
    const response = await request('/api/chat', { method: 'POST', body: { message: text } })
    await readEvents(response, (name, data) => {
      if (name === 'delta') {
        if (!streamed) reply.textContent = ''
        streamed = true
        reply.textContent += data.text
      }
      if (name === 'tool') {
        activity.hidden = false
        const label = toolLabels[data.name] ?? 'Working on your request'
        let chip = trace.lastElementChild
        if (data.phase === 'running') {
          chip = element('span', 'tool')
          trace.append(chip)
        }
        if (chip) {
          chip.dataset.phase = data.phase
          const symbol = { running: '◌', complete: '✓', failed: '!' }[data.phase]
          chip.textContent = `${symbol} ${data.name}${data.summary ? ` · ${data.summary}` : ''}`
        }
        activityLabel.textContent = data.phase === 'running'
          ? `${label}… · Details`
          : `${label}${data.name === 'search_restaurants' && data.phase === 'complete' && data.summary ? ` · ${data.summary}` : ''} · Details`
      }
      if (name === 'options') {
        const options = element('ul', 'dish-options')
        options.setAttribute('aria-label', 'Dishes that match your search')
        for (const [index, dish] of data.options.entries()) {
          const option = element('li', 'dish-option')
          const label = element('div', 'dish-option-label')
          const name = data.quantity > 1 ? `${data.quantity} × ${dish.name}` : dish.name
          label.append(element('strong', '', `${index + 1}. ${name}`),
            element('small', '', `${dish.restaurant} · ${dish.eta} min · ★ ${dish.rating.toFixed(1)}`))
          const price = element('span', 'dish-option-price', `₹${dish.total.toLocaleString('en-IN')}`)
          const button = element('button', 'dish-select', data.replacement ? 'Swap' : 'Add')
          button.type = 'button'
          button.setAttribute('aria-label', `${data.replacement ? 'Swap to' : 'Add'} ${dish.name}`)
          button.addEventListener('click', () => send(`Option ${index + 1}`, `${data.replacement ? 'Swap to' : 'Add'} ${name}`))
          choiceButtons.push(button)
          option.append(label, price, button)
          options.append(option)
        }
        genie.insertBefore(options, activity)
      }
      if (name === 'suggestions') {
        const examples = element('div', 'account-actions')
        examples.setAttribute('aria-label', 'Example messages')
        for (const prompt of data.items) {
          const button = element('button', 'secondary', prompt)
          button.type = 'button'
          button.addEventListener('click', () => send(prompt))
          choiceButtons.push(button)
          examples.append(button)
        }
        genie.append(examples)
      }
      if (name === 'cart') renderCart(data)
      if (name === 'order') trackOrder(data, genie)
      if (name === 'error') throw new Error(data.message)
      if (name === 'done') outcome = data.outcome
      if (name === 'done' && ['preview', 'reconfirm'].includes(data.outcome)) {
        action = element('button', 'primary approve', data.outcome === 'preview' ? 'Yes, confirm' : 'Yes, place order')
        action.addEventListener('click', () => send('yes'))
        genie.append(action)
      }
      scroll()
    })
    if (!outcome) throw new TypeError('The response was interrupted.')
    if (previousAction && action === previousAction && previousVersion === cartVersion && ['small_talk', 'information'].includes(outcome)) {
      previousAction.disabled = false
    }
    transcript = [...transcript, { user: displayText, reply: reply.textContent }].slice(-40)
    try { sessionStorage.setItem(transcriptKey, JSON.stringify(transcript)) } catch { /* The active conversation remains visible. */ }
    byId('chat-status').textContent = ''
    speakReply(reply.textContent)
  } catch (error) {
    if (error.status === 401) {
      useToken(null, true)
      clearChat()
      dialog.showModal()
    }
    reply.textContent = error.status === 401 ? 'Your session ended. Log in to continue.' : error instanceof TypeError
      ? 'The connection to Twiggy dropped. If you were placing an order, ask to track it before retrying. Otherwise, resend your message.'
      : error.message
    if (!box.value) box.value = text
    byId('chat-status').textContent = reply.textContent
  } finally {
    busy = false
    syncControls()
    if (outcome) byId('reply-announcement').textContent = reply.textContent
    scroll()
  }
}

function clearChat() {
  transcript = []
  sessionStorage.removeItem(transcriptKey)
  byId('reply-announcement').textContent = ''
  byId('chat-status').textContent = ''
  action = undefined
  choiceButtons = []
  messages.replaceChildren()
  byId('welcome').hidden = false
  orderStream?.abort()
  openOrderId = undefined
  orderElement = undefined
}

function toggleCart(show) {
  const wasOpen = cartPanel.classList.contains('open')
  cartPanel.classList.toggle('open', show)
  byId('show-cart').setAttribute('aria-expanded', String(show))
  for (const section of cartBackground) section.inert = show
  if (show) {
    cartPanel.setAttribute('role', 'dialog')
    cartPanel.setAttribute('aria-modal', 'true')
    byId('close-cart').focus()
  } else {
    cartPanel.removeAttribute('role')
    cartPanel.removeAttribute('aria-modal')
    if (wasOpen) (mobileCart.matches ? byId('show-cart') : box).focus()
  }
}

function authMode(next) {
  mode = next
  byId('signup-fields').hidden = next !== 'signup'
  for (const field of byId('signup-fields').querySelectorAll('input, select')) field.disabled = next !== 'signup'
  for (const item of dialog.querySelectorAll('[data-mode]')) item.classList.toggle('selected', item.dataset.mode === next)
  byId('auth-submit').textContent = next === 'signup' ? 'Create account' : 'Log in'
  authForm.elements.password.autocomplete = next === 'signup' ? 'new-password' : 'current-password'
  byId('auth-error').textContent = ''
}

form.addEventListener('submit', (event) => { event.preventDefault(); void send(box.value) })
const cartPanel = byId('cart-panel')
const cartBackground = document.querySelectorAll('.sidebar, .chat')
const mobileCart = window.matchMedia('(max-width: 780px)')
mobileCart.addEventListener('change', () => {
  if (!mobileCart.matches && cartPanel.classList.contains('open')) toggleCart(false)
})
cartPanel.addEventListener('keydown', (event) => {
  if (!cartPanel.classList.contains('open')) return
  if (event.key === 'Escape') {
    event.preventDefault()
    toggleCart(false)
  } else if (event.key === 'Tab') {
    const controls = cartPanel.querySelectorAll('button:not(:disabled)')
    const first = controls[0]
    const last = controls[controls.length - 1]
    if (event.target === (event.shiftKey ? first : last)) {
      event.preventDefault()
      const next = event.shiftKey ? last : first
      next.focus()
    }
  }
})
const speakReply = setupVoice({ mic: byId('microphone'), lang: byId('voice-language'), dictation: byId('dictation'),
  box, read: byId('read-replies'), readLabel: byId('read-replies-label'), status: byId('voice-status') })
box.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    void send(box.value)
  }
})
for (const prompt of document.querySelectorAll('[data-prompt]')) prompt.addEventListener('click', () => send(prompt.dataset.prompt))
byId('review').addEventListener('click', () => { toggleCart(false); void send('preview my cart') })
byId('show-cart').addEventListener('click', () => toggleCart(true))
byId('close-cart').addEventListener('click', () => toggleCart(false))
byId('new-chat').addEventListener('click', async () => {
  try {
    if (token) await request('/api/chat', { method: 'DELETE' })
    clearChat()
  } catch (error) {
    messages.append(element('p', 'form-error', error.message))
  }
})

function renderAccountView() {
  authForm.hidden = Boolean(token && !guest)
  byId('guest-preferences').hidden = Boolean(token)
  byId('profile-view').hidden = !token
  byId('logout-all').hidden = guest
  byId('show-delete-account').hidden = guest
  if (!authForm.hidden) authMode('signup')
}

byId('account').addEventListener('click', () => {
  renderAccountView()
  dialog.showModal()
})
byId('guest-preferences').addEventListener('click', async () => {
  try {
    await startGuest()
    renderAccountView()
    byId('edit-profile').click()
  } catch (error) { byId('auth-error').textContent = error.message }
})
byId('edit-profile').addEventListener('click', () => {
  if (!activeProfile) return
  for (const key of ['address', 'city', 'diet', 'budget']) profileForm.elements[key].value = activeProfile[key] ?? ''
  profileForm.elements.allergens.value = activeProfile.allergens.join(', ')
  profileForm.hidden = false
  profileForm.elements.address.focus()
})
profileForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  const data = new FormData(profileForm)
  const submit = byId('save-profile')
  const message = byId('account-error')
  submit.disabled = true
  message.textContent = ''
  try {
    await request('/api/profile', { method: 'PUT', body: {
      address: data.get('address').trim() || null, city: data.get('city'), diet: data.get('diet'),
      budget: Number(data.get('budget')), allergens: data.get('allergens').split(',').map((value) => value.trim()).filter(Boolean),
    } })
    action?.remove()
    for (const button of choiceButtons) button.disabled = true
    choiceButtons = []
    profileForm.hidden = true
    await refresh()
  } catch (error) { message.textContent = error.message }
  finally { submit.disabled = false }
})
byId('close-account').addEventListener('click', () => dialog.close())
dialog.addEventListener('close', () => {
  showDeleteAccount(false)
  profileForm.hidden = true
  byId('account-error').textContent = ''
})
for (const tab of dialog.querySelectorAll('[data-mode]')) tab.addEventListener('click', () => authMode(tab.dataset.mode))
byId('location').addEventListener('click', () => {
  if (!navigator.geolocation) return
  navigator.geolocation.getCurrentPosition((location) => {
    coordinates = [location.coords.latitude, location.coords.longitude]
    byId('location-note').textContent = 'Location attached to this address.'
  }, () => {
    byId('location-note').textContent = 'Location unavailable. ETA will use the selected city center.'
  })
})
authForm.addEventListener('submit', async (event) => {
  event.preventDefault()
  byId('auth-error').textContent = ''
  byId('auth-submit').disabled = true
  const data = new FormData(authForm)
  const body = { email: data.get('email'), password: data.get('password') }
  if (mode === 'signup') body.profile = {
    city: data.get('city'), address: data.get('address'), diet: data.get('diet'),
    budget: Number(data.get('budget')), allergens: data.get('allergens').split(',').map((item) => item.trim()).filter(Boolean),
    coordinates,
  }
  try {
    const result = await (await request(`/api/auth/${mode}`, { method: 'POST', body })).json()
    useToken(result.token, false)
    clearChat()
    authForm.reset()
    await refresh()
    dialog.close()
  } catch (error) {
    byId('auth-error').textContent = error.message
  } finally {
    byId('auth-submit').disabled = false
  }
})
function showDeleteAccount(show) {
  deleteForm.reset()
  deleteForm.hidden = !show
  byId('show-delete-account').setAttribute('aria-expanded', String(show))
  if (show) deleteForm.elements.password.focus()
}

const accountActions = ['logout', 'logout-all', 'show-delete-account', 'delete-account-submit', 'cancel-delete-account']
  .map(byId)

async function finishAccountAction(path, options) {
  if (accountActions[0].disabled) return
  for (const button of accountActions) button.disabled = true
  byId('account-error').textContent = ''
  try {
    await request(path, options)
    useToken(null, true)
    location.reload()
  } catch (error) {
    byId('account-error').textContent = error.message
  } finally {
    for (const button of accountActions) button.disabled = false
  }
}

byId('logout').addEventListener('click', () => finishAccountAction('/api/auth/logout', { method: 'POST' }))
byId('logout-all').addEventListener('click', () => finishAccountAction('/api/auth/logout-all', { method: 'POST' }))
byId('show-delete-account').addEventListener('click', () => showDeleteAccount(true))
byId('cancel-delete-account').addEventListener('click', () => {
  showDeleteAccount(false)
  byId('show-delete-account').focus()
})
deleteForm.addEventListener('submit', (event) => {
  event.preventDefault()
  const password = deleteForm.elements.password.value
  deleteForm.reset()
  void finishAccountAction('/api/auth/account', { method: 'DELETE', body: { password } })
})

const cityPicker = byId('city-select')
byId('chat-status').textContent = 'Connecting to Twiggy…'
const { cities } = await request('/api/cities').then((response) => response.json()).catch(() => ({ cities: [] }))
for (const city of cities) {
  const option = element('option', '', city)
  option.value = city
  cityPicker.append(option)
  byId('edit-city-select').append(option.cloneNode(true))
}
byId('chat-status').textContent = cities.length ? '' : 'Twiggy is currently unreachable. Check your connection and reload to restore your city list.'
await refresh().then(() => { if (token) restoreTranscript() }).catch((error) => {
  if (error.status === 401) {
    useToken(null, true)
    byId('chat-status').textContent = 'Your session ended. Open your profile to log in.'
  } else {
    restoreTranscript()
    byId('chat-status').textContent = 'Your cart could not load. Check your connection and reload.'
  }
})
if (token) {
  try {
    const order = await (await request('/api/orders/active')).json()
    if (order) {
      const card = element('article', 'message assistant')
      messages.append(card)
      byId('welcome').hidden = true
      trackOrder(order, card)
    }
  } catch { /* The cart remains available when tracking cannot be restored. */ }
}
