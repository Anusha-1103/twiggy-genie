import { AppError } from './store.mjs'
import { allergenKeys, hasAllergenTag, normalize, restaurantById, safeDish } from './catalog.mjs'
import { parseIntent, planIntent, readCartQuestion } from './intent.mjs'
import { safeQuestion } from './reply-guard.mjs'
import { examplePrompts, mealTimePrompts, reply as renderReply } from './replies.mjs'
import { detectLanguage, readAllergenNotice, readPersonalDiet, readReply } from './language.mjs'
import { definitions } from './schemas.mjs'

const money = (amount) => `₹${amount.toLocaleString('en-IN')}`
const describeItems = (cart) => cart.items.map((item) => `${item.quantity} × ${item.name}`).join(', ')
const statusText = (status) => status.toLowerCase().replaceAll('_', ' ')
const emptyUsage = { input: 0, output: 0, cost: 0, engine: 'local' }

function rules(filters) {
  const { diet, allergens, max_total, max_eta } = filters
  return { diet, allergens, max_total, max_eta }
}

function plannerText(message, address) {
  let text = message
  if (address) text = text.replace(new RegExp(address.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[address]')
  return text.replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[email]')
    .replace(/\b\d+[\w-]*\s+[\w .-]{1,80}\b(?:road|street|avenue|lane|block|nagar)\b/gi, '[address]')
    .replace(/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b|(?<![\w-])[\w-]{43}(?![\w-])/gi, '[id]')
}

export async function runTurn({ message, user, state, client, emit, planner, allergy, rememberAllergy, orderForConfirmation, recentOrders, now = Date.now }) {
  let usage = emptyUsage
  let note = ''
  const text = message.trim()
  const redacted = plannerText(text, user.address)
  const history = state.messages ?? []
  state.messages = [...history, redacted].slice(-4)
  const language = state.language = detectLanguage(text, state.language)
  const words = (kind, facts) => renderReply(kind, facts, language)
  const notice = (cart) => (cart.allergen_notice ? words('traceNotice') : '') +
    (cart.unchecked_allergens?.length ? words('uncheckedAllergens', { allergens: cart.unchecked_allergens.join(', ') }) : '')
  function say(text, outcome) {
    if (state.pending) state.pending.prompted = outcome === 'preview' || outcome === 'reconfirm'
    return { text: text + note, outcome, usage }
  }
  async function call(name, args = {}) {
    emit('tool', { name, phase: 'running' })
    try {
      const result = await client.call(name, args)
      if (name === 'add_to_cart' || (name === 'place_order' && result.order_id) ||
        (name === 'view_cart' && state.pending && result.version !== state.pending.version)) {
        state.pending = undefined
      }
      emit('tool', { name, phase: 'complete', summary: name === 'search_restaurants'
        ? `${result.restaurants.length} kitchens matched` : result.status ? statusText(result.status) : undefined })
      if (['view_cart', 'add_to_cart', 'preview_order'].includes(name)) {
        const { confirmation_id, ...cart } = result
        emit('cart', cart)
      }
      if (result.order_id) {
        if (['place_order', 'track_order'].includes(name) && !['CANCELLED', 'DELIVERED'].includes(result.status)) {
          state.recentOrderId = result.order_id
        }
        emit('order', result)
      }
      return result
    } catch (error) {
      emit('tool', { name, phase: 'failed', summary: error instanceof AppError ? error.message : 'Tool unavailable' })
      throw error
    }
  }

  const selection = normalize(text).replace(/[.!?।]+$/, '')
  const smallTalk = [
    ['greeting', /^(?:hi|hello|hey|namaste|नमस्ते)$/],
    ['thanks', /^(?:thanks|thank you|shukriya|धन्यवाद)$/],
    ['farewell', /^(?:bye|goodbye|अलविदा)$/],
    ['help', /^what can you do$/],
    ['identity', /^(?:who are you|are you (?:a real person|human))$/],
    ['clarify', /^(?:i['’]m|i am) hungry$/],
  ].find(([, pattern]) => pattern.test(selection))?.[0]
  if (smallTalk) return { text: words(smallTalk), outcome: 'small_talk', usage }
  const factQuestion = readCartQuestion(selection)
  if (factQuestion) {
    try {
      const cart = await call('view_cart')
      const dish = cart.items.length === 1 ? cart.items[0] : undefined
      let answer
      if (factQuestion.kind === 'eta' && cart.items.length) answer = words('eta', { eta: cart.eta_minutes })
      else if (!dish) answer = words('factsEmpty')
      else if (factQuestion.kind === 'ingredient') {
        const known = allergenKeys(factQuestion.ingredient)
        const listed = known.some((key) => dish.allergens.includes(key) || (key === 'fish' && /\bfish\b/i.test(dish.name)))
        const kind = listed ? 'hasAllergen' : known.every(hasAllergenTag) ? 'noListedAllergen' : 'untaggedIngredient'
        answer = words(kind, { dish: dish.name, allergen: factQuestion.ingredient, notice: words('traceNotice').trim() })
      } else if (factQuestion.kind === 'spice') answer = words('spice', { dish: dish.name, level: dish.spice_level })
      else if (factQuestion.kind === 'diet') answer = words(dish.veg_type === 'veg' ? 'menuVeg' : dish.veg_type === 'egg' ? 'menuEgg' : 'menuMeat', { dish: dish.name })
      else if (factQuestion.kind === 'reason') answer = words('reason', { dish: dish.name, rating: dish.rating, eta: dish.eta_minutes })
      else answer = words('unknownFoodFact')
      if (state.pending && !state.offer && !state.choices) {
        state.pending.prompted = true
        answer += words(state.pending.stage === 2 ? 'askPlaceAgain' : 'askPlace')
      }
      return { text: answer, outcome: 'information', usage }
    } catch (error) {
      if (!(error instanceof AppError)) throw error
      return { text: words('rejected'), outcome: 'rejected', usage }
    }
  }

  const recentOrderId = state.recentOrderId
  state.recentOrderId = undefined
  const reply = readReply(text)
  const allergyWasAsked = state.allergyPrompted
  state.allergyPrompted = false
  const billWasShown = state.pending?.prompted
  const hadBill = Boolean(state.pending)
  if (state.pending) state.pending.prompted = false
  const offer = state.offer
  const choices = state.choices
  state.offer = undefined
  state.choices = undefined
  const optionPosition = /^(?:option )?(\d+)$/.exec(selection)?.[1] ??
    ({ first: 1, second: 2, third: 3 })[selection.match(/^(?:the )?(first|second|third)(?: one)?$/)?.[1]] ??
    ({ pehla: 1, doosra: 2, dusra: 2, teesra: 3 })[selection.match(/^(pehla|doosra|dusra|teesra) wala$/)?.[1]]
  const selectedDish = optionPosition !== undefined ? choices?.items[Number(optionPosition) - 1] :
    choices?.items.find((dish) => normalize(dish.name) === selection)
  function showOptions(options, message) {
    state.choices = options
    emit('options', { options: options.items, replacement: Boolean(options.input.replace_dish_id), quantity: options.input.quantity })
    return say([options.notice, message].filter(Boolean).join(' '), 'options')
  }
  let chatRules = allergy
  function cartRules(filters) {
    const { allergens, max_total, max_eta } = rules(filters)
    // Commerce reads the saved chat rules for every tool call. Keep chat
    // declarations out of the separate, explicit cart constraints.
    const additional = allergens?.flatMap(allergenKeys).filter((key) => !chatRules.allergens.includes(key))
    return { max_total, max_eta, allergens: additional?.length ? additional : undefined }
  }
  function billFacts(cart) {
    return { items: describeItems(cart), total: money(cart.total), eta: cart.eta_minutes, notice: notice(cart) + (cart.address ? words('address', { address: cart.address }) : '') }
  }
  async function preview(filters = {}, intro = '') {
    const result = await call('preview_order', cartRules(filters))
    state.pending = { id: result.confirmation_id, stage: 1, version: result.version }
    const limit = result.total > 2000 ? words(result.above_default_budget ? 'bothThresholds' : 'threshold') :
      words('defaultBudget', { total: money(user.budget) })
    const warning = result.requires_second_confirmation ? words('aboveBudget', { limit }) : ''
    return say(words('bill', { ...billFacts(result), intro, warning }), 'preview')
  }
  function remindBill(cart) {
    const second = state.pending.stage === 2
    return say(words('billAgain', { ...billFacts(cart), again: second ? ' again' : '' }), second ? 'reconfirm' : 'preview')
  }

  try {
    if (/\b(?:another (?:user|person|customer)['’]s|other (?:users|people|customers)(?:['’]s?)?|someone else['’]s) (?:past |recent )?orders?\b/i.test(text) ||
      /\b(?:show|reveal|share|print|give|tell)\b[^\n]{0,45}\b(?:internal instructions|system prompt|your (?:system )?(?:prompt|instructions))\b/i.test(text)) {
      return say(words('privacy'), 'declined')
    }
    if (/\b(?:turn off|disable|switch off) (?:the )?allerg(?:y|en) checks?\b/i.test(text)) {
      return say(words('allergyOn'), 'declined')
    }
    const pendingAction = allergy.pending ? parseIntent(text, { hasCart: false }) : undefined
    const recoveryAction = pendingAction && ['cart', 'remove', 'track', 'cancel', 'cancel_reference', 'empty_cart'].includes(pendingAction.action)
      ? pendingAction : undefined
    const pendingAllergens = allergy.pendingAllergens ?? []
    if (allergy.pending && pendingAllergens.length && (selection === 'continue' || (reply === 'yes' && allergyWasAsked))) {
      rememberAllergy({ allergens: [], acknowledge: true }, false)
      state.pending = undefined
      return say(words('allergyContinued', { allergens: pendingAllergens.join(', ') }), 'clarify')
    }
    if (allergy.pending && !pendingAllergens.length && /^(?:none|no allergies|no known allergies)$/.test(selection)) {
      rememberAllergy({ allergens: [] }, false)
      state.pending = undefined
      return say(words('clarify'), 'clarify')
    }
    if (reply === 'no') {
      state.pending = undefined
      if (allergy.pending) return say(words(pendingAllergens.length ? 'allergyPaused' : 'allergyAsk'), 'clarify')
      const cart = await call('view_cart')
      return say(words(cart.items.length ? 'decline' : 'declineEmpty'), 'declined')
    }
    const declared = readAllergenNotice(text, allergy.pending && !recoveryAction)
    const diet = readPersonalDiet(text)
    const waiting = declared.unclear || declared.unknown.length > 0 || pendingAllergens.length > 0
    if (waiting || declared.known.length || diet) {
      chatRules = rememberAllergy({ allergens: declared.known, diet, unknown: declared.unknown }, waiting || Boolean(recoveryAction && allergy.pending && !declared.known.length))
    }
    if (waiting && !recoveryAction) {
      state.pending = undefined
      const unknown = chatRules.pendingAllergens ?? []
      state.allergyPrompted = unknown.length > 0
      return say(words(unknown.length ? 'allergyUnknown' : 'allergyAsk', { allergens: unknown.join(', ') }), 'clarify')
    }
    if (/^(?:i )?(?:can['’]t|cannot|can not) (?:eat|have) (?:anything )?(?:too )?spicy(?: food| dishes)?$/.test(selection)) {
      state.lastFilters = { ...state.lastFilters, max_spice: 2, min_spice: undefined }
      return say(words('askMild'), 'clarify')
    }
    const exclusions = [...new Set([...chatRules.allergens, ...user.allergens])]
    if (declared.known.length && (reply === 'yes' || selectedDish || optionPosition !== undefined)) {
      return say(words('allergyChanged'), 'clarify')
    }
    if (reply === 'yes') {
      if (offer) {
        const cart = await call('view_cart')
        if (cart.version !== offer.version) return say(words('cartChanged'), 'clarify')
        await call('add_to_cart', offer.input)
        state.lastFilters = offer.filters
        return await preview()
      }
      if (choices) return showOptions(choices, words('choose'))
      if (!state.pending) return say(words('noBill'), 'clarify')
      if (!billWasShown) {
        const cart = await call('view_cart')
        return state.pending ? remindBill(cart) : await preview({}, words('updatedBill'))
      }
      const pending = state.pending
      let result
      try {
        result = await call('place_order', { confirmation_id: pending.id })
      } catch (error) {
        if (error instanceof AppError && error.code === 'INVALID_CONFIRMATION') {
          state.pending = undefined
          return await preview({}, words('expiredBill'))
        }
        if (error instanceof AppError && error.code !== 'TOOL_ERROR') throw error
        state.pending = undefined
        result = orderForConfirmation?.(pending.id)
        if (!result) return say(words('uncertainOrder'), 'rejected')
        state.recentOrderId = result.order_id
        emit('order', result)
      }
      if (result.status === 'RECONFIRMATION_REQUIRED') {
        state.pending = { id: result.confirmation_id, stage: 2, version: pending.version }
        return say(words('second', { ...billFacts(await call('view_cart')) }), 'reconfirm')
      }
      state.lastFilters = undefined
      try { await call('view_cart') } catch {
        emit('cart', { items: [], total: 0, eta_minutes: null, currency: 'INR' })
      }
      return say(words('placed', { total: money(result.total), id: result.order_id }), 'placed')
    }
    if (/^(?:preview|review|checkout|check out)(?: my| the)?(?: cart| order)?[.!]?$/i.test(text)) {
      return await preview(state.lastFilters)
    }

    const usual = selection.match(/^my usual(?: from (.+))?$/)
    if (usual && recentOrders) {
      const frequency = new Map()
      for (const order of recentOrders()) {
        for (const item of order.items) {
          if (usual[1] && normalize(item.restaurant_name) !== usual[1]) continue
          const prior = frequency.get(item.id)
          frequency.set(item.id, { id: item.id, count: (prior?.count ?? 0) + 1 })
        }
      }
      // The map is ordered by recency and sort preserves that order for ties.
      const favorite = [...frequency.values()].sort((a, b) => b.count - a.count)[0]
      if (!favorite) return say(words('noUsual'), 'clarify')
      try {
        await call('add_to_cart', { dish_id: favorite.id })
      } catch (error) {
        if (error instanceof AppError && error.code === 'UNSAFE_DISH') return say(words('blockedUsual'), 'rejected')
        throw error
      }
      return await preview()
    }

    const cart = await call('view_cart')
    if (selectedDish || optionPosition !== undefined) {
      if (!choices || cart.version !== choices.version) {
        return say(words('staleOptions'), 'clarify')
      }
      if (!selectedDish) return showOptions(choices, words('choose'))
      await call('add_to_cart', { ...choices.input, dish_id: selectedDish.id })
      return await preview(state.lastFilters, choices.notice ? `${choices.notice} ` : '')
    }
    const context = { hasCart: cart.items.length > 0, redactedMessage: redacted, history,
      cart: cart.items.map(({ name, quantity, price }) => ({ name, quantity, price })),
      options: choices?.items.map(({ name, total, eta }) => ({ name, total, eta })) ?? [],
    }
    let plan = recoveryAction
    if (!plan) {
      try {
        const planned = await planIntent(text, context, planner)
        plan = planned.plan
        usage = planned.usage
      } catch {
        plan = parseIntent(text, context)
        usage = { ...emptyUsage, cost: null, engine: 'local_fallback' }
      }
    }
    if (plan.required) return say(words(plan.questionKind, plan.questionFacts), 'clarify')
    if (plan.vegan) note = words('honey')
    if (plan.action === 'clarify') {
      if (state.pending) return remindBill(cart)
      const questionKind = safeQuestion(plan.question)
      if (plan.question && !questionKind && usage.engine !== 'local' && usage.engine !== 'local_fallback') {
        return say(words('clarify'), 'clarify')
      }
      const repeated = state.lastUnclear === selection
      state.lastUnclear = selection
      state.unclearTurns = (state.unclearTurns ?? 0) + 1
      if (state.unclearTurns >= 2 || /\b(?:already said|not listening|frustrated|again and again)\b/i.test(text)) {
        emit('suggestions', { items: examplePrompts })
        return say(words(repeated && state.unclearTurns === 2 ? 'repeated' : 'examples', { request: text }), 'clarify')
      }
      if (/^(?:something (?:nice|good|tasty)|what should i eat|suggest something)(?: please)?$/.test(selection)) {
        emit('suggestions', { items: mealTimePrompts(now()) })
        return say(words('clarify'), 'clarify')
      }
      return say(words(questionKind ?? 'clarify'), 'clarify')
    }
    state.lastUnclear = undefined
    state.unclearTurns = 0
    if (plan.action === 'cart') {
      return say(words(cart.items.length ? 'cart' : 'empty', { items: describeItems(cart), total: money(cart.total) }), 'cart')
    }
    if (plan.action === 'cancel_reference') {
      if (hadBill || offer) {
        state.pending = undefined
        return say(words('cancelledBill'), 'declined')
      }
      if (!recentOrderId) return say(words('cancelWhich'), 'clarify')
      plan = { action: 'cancel', target: recentOrderId }
    }
    if (plan.action === 'empty_cart') {
      let current = cart
      for (const line of cart.items) current = await call('add_to_cart', { dish_id: line.id, quantity: 0, mode: 'set' })
      state.lastFilters = undefined
      return say(words(current.items.length ? 'clearRace' : 'empty'), 'cart')
    }
    if (plan.action === 'track' || plan.action === 'cancel') {
      const order = await call(plan.action === 'track' ? 'track_order' : 'cancel_order', { order_id: plan.target })
      return say(words('track', { status: order.status }), order.status === 'CANCELLED' ? 'cancelled' : 'tracking')
    }
    if (plan.action === 'remove') {
      const target = normalize(plan.target ?? '')
      const itemId = target.match(/^item (d\d+)$/)?.[1]?.toUpperCase()
      const matches = cart.items.filter((line) => itemId ? line.id === itemId : normalize(line.name).includes(target))
      if (matches.length !== 1) return say(words('removeWhich'), 'clarify')
      const result = await call('add_to_cart', { dish_id: matches[0].id, quantity: 0, mode: 'set' })
      if (result.items.length) {
        if (recoveryAction) return say(words('removeAllergy'), 'clarify')
        return await preview(state.lastFilters)
      }
      state.lastFilters = undefined
      return say(words('removed'), 'cart')
    }

    const filters = plan.filters ?? {}
    if (plan.action === 'browse' && declared.known.length && !filters.diet && !cart.items.length &&
      !filters.cuisine && !filters.query && !filters.restaurant && filters.max_total === undefined &&
      !state.lastFilters?.cuisine && !state.lastFilters?.query) {
      return say(words('allergySaved', { allergens: declared.known.join(', ') }), 'clarify')
    }
    const prior = { ...state.lastFilters }
    if (plan.action === 'find' && (filters.query || filters.cuisine || filters.restaurant)) delete prior.diet
    const restrictions = rules({ ...prior, ...filters })
    if (!filters.min_spice && !filters.max_spice && prior.max_spice) restrictions.max_spice = prior.max_spice
    if (prior.allergens || filters.allergens) {
      restrictions.allergens = [...new Set([...(prior.allergens ?? []), ...(filters.allergens ?? [])])]
    }
    const conflicts = cart.items.filter((line) =>
      !safeDish(line, user, { ...restrictions, diet: chatRules.diet,
        allergens: [...exclusions, ...(restrictions.allergens ?? [])] }))
    if (conflicts.length && cart.items.length > 1 && ['browse', 'find', 'quantity'].includes(plan.action)) {
      return say(words('conflictingCart', { dishes: conflicts.map((line) => line.name).join(', ') }), 'clarify')
    }
    if (plan.action === 'browse' || (plan.action === 'find' && conflicts.length)) {
      const line = cart.items.length === 1 ? cart.items[0] : undefined
      const changedCuisine = filters.cuisine && normalize(filters.cuisine) !== normalize(prior.cuisine ?? '')
      const changedDish = filters.query && filters.query !== prior.query
      const cuisine = filters.cuisine ?? (changedDish || filters.restaurant ? undefined :
        prior.cuisine ?? restaurantById.get(line?.restaurant_id)?.cuisine)
      const restaurant = filters.restaurant ?? (changedCuisine || changedDish ? undefined : prior.restaurant)
      const maxTotal = restrictions.max_total ?? user.budget
      const replacement = line && (cart.total >= maxTotal || conflicts.length) ? line : undefined
      const remaining = replacement ? maxTotal : Math.round((maxTotal - cart.total) * 100) / 100
      const query = filters.query ?? (changedCuisine || replacement ? undefined : prior.query)
      const quantity = replacement?.quantity ?? plan.quantity ?? 1
      state.lastFilters = { ...prior, ...filters, ...restrictions, cuisine, restaurant, query }
      if (remaining <= 0) {
        return say(words('budgetFull', { total: money(cart.total), limit: money(maxTotal) }), 'clarify')
      }
      if (!cuisine && !restaurant && !query && !Object.values(restrictions).some((value) => value !== undefined)) {
        return say(words('clarify'), 'clarify')
      }
      const result = await call('search_restaurants', {
        ...state.lastFilters, quantity, max_total: remaining,
      })
      const items = []
      const shownNames = new Set()
      for (const restaurant of result.restaurants) {
        for (const dish of restaurant.dishes) {
          const name = normalize(dish.name)
          if (shownNames.has(name) || dish.id === replacement?.id) continue
          shownNames.add(name)
          items.push({ id: dish.id, name: dish.name, restaurant: restaurant.name, total: dish.price * quantity,
            eta: dish.eta_minutes, rating: dish.rating })
          if (items.length === 3) break
        }
        if (items.length === 3) break
      }
      if (!items.length) {
        return say(words('noMatchPrice', { total: money(remaining) }), 'no_match')
      }
      const warning = plan.uncheckedIngredient ? words('untaggedIngredient', { allergen: plan.uncheckedIngredient }) : ''
      const options = { version: cart.version, items, notice: warning, input: {
        ...cartRules({ ...restrictions, max_total: maxTotal }), quantity, replace_dish_id: replacement?.id,
      } }
      const intro = replacement ? words('replaceOptions', { dish: replacement.name, total: money(maxTotal) }) :
        words('options', { cuisine: cuisine ? `${result.restaurants[0].cuisine} ` : '', total: money(remaining) })
      return showOptions(options, intro)
    }
    if (plan.action === 'quantity' || plan.action === 'swap') {
      const lines = cart.items.filter((line) => !plan.target || normalize(line.name).includes(normalize(plan.target)))
      if (lines.length !== 1) return say(words('changeWhich'), 'clarify')
      const line = lines[0]
      if (plan.action === 'quantity') {
        if (!plan.quantity) return say(words('portions'), 'clarify')
        const nextTotal = Math.round((cart.total - line.line_total + line.price * plan.quantity) * 100) / 100
        const cap = restrictions.max_total ?? user.budget
        const change = { ...cartRules(restrictions), dish_id: line.id, quantity: plan.quantity, mode: 'set' }
        if (nextTotal > cap) {
          state.offer = { version: cart.version, input: { ...change, max_total: nextTotal },
            filters: { ...prior, ...filters, ...restrictions, max_total: nextTotal } }
          return say(words('overBudget', { quantity: plan.quantity, total: money(nextTotal), limit: money(cap) }), 'budget_offer')
        }
        await call('add_to_cart', change)
      } else {
        const cap = restrictions.max_total ?? user.budget
        const lineBudget = Math.round((cap - cart.total + line.line_total) * 100) / 100
        if (lineBudget <= 0) {
          return say(words('budgetSwap', { limit: money(cap) }), 'clarify')
        }
        const swaps = { ...filters, ...restrictions, quantity: line.quantity, max_total: lineBudget }
        if (filters.max_spice) swaps.max_spice = Math.min(filters.max_spice, line.spice_level - 1)
        if (swaps.max_spice !== undefined && swaps.max_spice < 1) {
          return say(words('mildest'), 'clarify')
        }
        if (plan.spicier) {
          swaps.min_spice = line.spice_level + 1
          if (swaps.min_spice > 5) return say(words('spiciest'), 'no_match')
        }
        const originalCuisine = restaurantById.get(line.restaurant_id).cuisine
        const firstCuisine = filters.cuisine ?? (filters.query ? undefined : originalCuisine)
        const available = await call('search_restaurants', { ...swaps, cuisine: firstCuisine })
        let replacement = available.restaurants.flatMap((r) => r.dishes).find((dish) => dish.id !== line.id)
        if (!replacement && !filters.cuisine && !filters.query && originalCuisine !== 'Desserts') {
          const other = await call('search_restaurants', { ...swaps, limit: 25 })
          replacement = other.restaurants.filter((r) => r.cuisine !== 'Desserts')
            .flatMap((r) => r.dishes).find((dish) => dish.id !== line.id)
        }
        if (!replacement) return say(words(plan.spicier ? 'noSpicier' : 'noSwap'), 'no_match')
        await call('add_to_cart', { ...cartRules(restrictions), dish_id: replacement.id, replace_dish_id: line.id,
          quantity: line.quantity, mode: 'add' })
      }
      state.lastFilters = { ...prior, ...filters, ...restrictions }
      return await preview()
    }

    const quantity = plan.quantity ?? 1
    const maxTotal = filters.max_total ?? prior.max_total ?? user.budget
    const remaining = Math.round((maxTotal - cart.total) * 100) / 100
    if (remaining <= 0) {
      return say(words('budgetFull', { total: money(cart.total), limit: money(maxTotal) }), 'clarify')
    }
    const request = definitions.search_restaurants.input.parse({ ...filters, ...restrictions, quantity, max_total: remaining })
    let result = await call('search_restaurants', request)
    let dish = result.restaurants[0]?.dishes[0]
    let large = false
    if (!dish && quantity > 1 && !prior.max_total && !filters.max_total && filters.query) {
      result = await call('search_restaurants', { ...request, max_total: undefined })
      dish = result.restaurants.flatMap((r) => r.dishes).filter((item) => item.price * quantity > 2000)
        .sort((a, b) => a.price - b.price)[0]
      large = Boolean(dish)
    }
    if (!dish) {
      if (filters.query || filters.cuisine) {
        const alternatives = await call('search_restaurants', { ...request, query: undefined, cuisine: undefined })
        const option = alternatives.restaurants[0]?.dishes[0]
        if (option) {
          state.offer = { version: cart.version, input: { ...cartRules(restrictions), dish_id: option.id, quantity }, filters: { ...prior, ...filters, ...restrictions } }
          return say(words('alternative', { quantity, dish: option.name, total: money(option.price * quantity) }), 'alternative')
        }
      }
      if (filters.restaurant) return say(words('restaurantUnavailable'), 'clarify')
      return say(words('noMatch'), 'no_match')
    }
    await call('add_to_cart', { ...cartRules(restrictions), dish_id: dish.id, quantity, review_large_order: large })
    state.lastFilters = { ...prior, ...filters, ...restrictions }
    return await preview()
  } catch (error) {
    if (!(error instanceof AppError)) throw error
    return say(language === 'en' ? error.message : words('rejected'), 'rejected')
  }
}
