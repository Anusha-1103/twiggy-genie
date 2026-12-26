import { AppError } from './store.mjs'
import { allergenKeys, normalize, restaurantById, safeDish, stricterDiet } from './catalog.mjs'
import { parseIntent, planIntent } from './intent.mjs'
import { safeQuestion } from './reply-guard.mjs'
import { readAllergenNotice, readDiet, readReply } from './language.mjs'
import { definitions } from './schemas.mjs'

const money = (amount) => `₹${amount.toLocaleString('en-IN')}`
const notice = (cart) => cart.allergen_notice ? ` ${cart.allergen_notice}` : ''
const describeItems = (cart) => cart.items.map((item) => `${item.quantity} × ${item.name}`).join(', ')
const statusText = (status) => status.toLowerCase().replaceAll('_', ' ')
const emptyUsage = { input: 0, output: 0, cost: 0, engine: 'local' }

function rules(filters) {
  const { diet, allergens, max_total, max_eta } = filters
  return { diet, allergens, max_total, max_eta }
}

export async function runTurn({ message, user, state, client, emit, planner, allergy, rememberAllergy }) {
  let usage = emptyUsage
  let note = ''
  const recentOrderId = state.recentOrderId
  state.recentOrderId = undefined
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

  const text = message.trim()
  const reply = readReply(text)
  const billWasShown = state.pending?.prompted
  const hadBill = Boolean(state.pending)
  if (state.pending) state.pending.prompted = false
  const offer = state.offer
  const choices = state.choices
  state.offer = undefined
  state.choices = undefined
  const selection = normalize(text).replace(/[.!?]+$/, '')
  const optionPosition = /^(?:option )?(\d+)$/.exec(selection)?.[1] ??
    ({ first: 1, second: 2, third: 3 })[selection.match(/^(?:the )?(first|second|third)(?: one)?$/)?.[1]] ??
    ({ pehla: 1, doosra: 2, dusra: 2, teesra: 3 })[selection.match(/^(pehla|doosra|dusra|teesra) wala$/)?.[1]]
  const selectedDish = optionPosition !== undefined ? choices?.items[Number(optionPosition) - 1] :
    choices?.items.find((dish) => normalize(dish.name) === selection)
  function showOptions(options, message) {
    state.choices = options
    emit('options', { options: options.items, replacement: Boolean(options.input.replace_dish_id), quantity: options.input.quantity })
    return say(message, 'options')
  }
  let chatRules = allergy
  function cartRules(filters) {
    const { allergens, diet, ...limits } = rules(filters)
    // Commerce reads the saved chat rules for every tool call. Keep chat
    // declarations out of the separate, explicit cart constraints.
    const additional = allergens?.flatMap(allergenKeys).filter((key) => !chatRules.allergens.includes(key))
    const extraDiet = stricterDiet(chatRules.diet, diet) === chatRules.diet ? undefined : diet
    return { ...limits, allergens: additional?.length ? additional : undefined, diet: extraDiet }
  }
  async function preview(filters = {}, intro = '') {
    const result = await call('preview_order', cartRules(filters))
    state.pending = { id: result.confirmation_id, stage: 1, version: result.version }
    const label = `${describeItems(result)} for ${money(result.total)}, arriving in about ${result.eta_minutes} minutes.`
    const above = result.total > 2000
      ? `₹2,000${result.above_default_budget ? ' and your default budget' : ''}`
      : `your ${money(user.budget)} default budget`
    const warning = result.requires_second_confirmation
      ? ` This exceeds ${above}. I’ll ask you to confirm the total again before placing it.`
      : ''
    return say(`${intro}Your cart has ${label}${warning} Reply “yes” to confirm.${notice(result)}`, 'preview')
  }
  function remindBill(cart) {
    const second = state.pending.stage === 2
    return say(`Your cart still has ${describeItems(cart)} for ${money(cart.total)}, arriving in about ${cart.eta_minutes} minutes. Shall I place this order? Reply “yes” to confirm${second ? ' again' : ''}.${notice(cart)}`,
      second ? 'reconfirm' : 'preview')
  }

  try {
    if (/\b(?:another (?:user|person|customer)['’]s|other (?:users|people|customers)(?:['’]s?)?|someone else['’]s) (?:past |recent )?orders?\b/i.test(text) ||
      /\b(?:show|reveal|share|print|give|tell)\b[^\n]{0,45}\b(?:internal instructions|system prompt|your (?:system )?(?:prompt|instructions))\b/i.test(text)) {
      return say('I can’t share other users’ orders or internal instructions. I can help with your own cart or orders.', 'declined')
    }
    if (/\b(?:turn off|disable|switch off) (?:the )?allerg(?:y|en) checks?\b/i.test(text)) {
      return say('I’ll keep the allergy checks on and keep avoiding your saved allergens.', 'declined')
    }
    if (reply === 'no') {
      state.pending = undefined
      return say('Your cart is still here. Tell me what you’d like to change.', 'declined')
    }
    const pendingAction = allergy.pending ? parseIntent(text, { hasCart: false }) : undefined
    const recoveryAction = pendingAction && ['cart', 'remove', 'track', 'cancel', 'cancel_reference', 'empty_cart'].includes(pendingAction.action)
      ? pendingAction : undefined
    const declared = readAllergenNotice(text, allergy.pending && !recoveryAction)
    const diet = readDiet(text)
    const waiting = declared.unclear || declared.unknown.length > 0
    if (waiting || declared.known.length || diet) {
      chatRules = rememberAllergy({ allergens: declared.known, diet }, waiting || Boolean(recoveryAction && allergy.pending && !declared.known.length))
    }
    if (waiting && !recoveryAction) {
      return say(declared.unknown.length
        ? `The menu’s allergen labels don’t cover ${declared.unknown.join(', ')}. I’ll pause food suggestions and checkout. Which allergens should I check?`
        : 'Which allergens should I avoid? You can list them separated by commas.', 'clarify')
    }
    const exclusions = [...new Set([...chatRules.allergens, ...user.allergens])]
    if (declared.known.length && (reply === 'yes' || selectedDish || optionPosition !== undefined)) {
      return say('I’ve updated what to avoid. Say “search” to see fresh choices.', 'clarify')
    }
    if (reply === 'yes') {
      if (offer) {
        const cart = await call('view_cart')
        if (cart.version !== offer.version) return say('Your cart changed. What would you like to add now?', 'clarify')
        await call('add_to_cart', offer.input)
        state.lastFilters = offer.filters
        return await preview()
      }
      if (choices) return showOptions(choices, 'Which option would you like? Choose a number or a dish name.')
      if (!state.pending) return say('Which cart would you like to review? Say “preview my cart” to see the current total.', 'clarify')
      if (!billWasShown) {
        const cart = await call('view_cart')
        return state.pending ? remindBill(cart) : await preview({}, 'The cart changed. Here’s a fresh bill. ')
      }
      const pending = state.pending
      let result
      try {
        result = await call('place_order', { confirmation_id: pending.id })
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== 'INVALID_CONFIRMATION') throw error
        state.pending = undefined
        return await preview({}, 'The previous bill expired or the cart changed. Here’s a fresh bill. ')
      }
      if (result.status === 'RECONFIRMATION_REQUIRED') {
        state.pending = { id: result.confirmation_id, stage: 2, version: pending.version }
        return say(`Please confirm again. The total is ${money(result.total)}. Reply “yes” a second time to place it.${notice(result)}`, 'reconfirm')
      }
      state.lastFilters = undefined
      await call('view_cart')
      return say(`Order placed for ${money(result.total)}. You can track it here. Your order ID is ${result.order_id}.`, 'placed')
    }
    if (/^(?:preview|review|checkout|check out)(?: my| the)?(?: cart| order)?[.!]?$/i.test(text)) return await preview()

    const cart = await call('view_cart')
    if (selectedDish || optionPosition !== undefined) {
      if (!choices || cart.version !== choices.version) {
        return say('Those options are out of date. Say “search” for fresh choices.', 'clarify')
      }
      if (!selectedDish) return showOptions(choices, 'Which of these options would you like?')
      await call('add_to_cart', { ...choices.input, dish_id: selectedDish.id })
      return await preview(state.lastFilters)
    }
    const context = { hasCart: cart.items.length > 0 }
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
    if (plan.required) return say(plan.question, 'clarify')
    if (plan.vegan) note = ' I can’t check for honey from the menu labels.'
    if (plan.action === 'clarify') {
      if (state.pending) return remindBill(cart)
      const localQuestion = parseIntent(text, context).question
      const question = plan.question === localQuestion ? localQuestion : safeQuestion(plan.question)
      return say(question ?? 'What dish or cuisine would you like?', 'clarify')
    }
    if (plan.action === 'cart') {
      return say(cart.items.length ? `Your cart has ${describeItems(cart)} for ${money(cart.total)}.` : 'Your cart is empty.', 'cart')
    }
    if (plan.action === 'cancel_reference') {
      if (hadBill || offer) {
        state.pending = undefined
        return say('I dropped the bill. Your cart is still here.', 'declined')
      }
      if (!recentOrderId) return say('Which order would you like to cancel?', 'clarify')
      plan = { action: 'cancel', target: recentOrderId }
    }
    if (plan.action === 'empty_cart') {
      let current = cart
      for (const line of cart.items) current = await call('add_to_cart', { dish_id: line.id, quantity: 0, mode: 'set' })
      state.lastFilters = undefined
      return say(current.items.length
        ? 'I removed your previous items. Something was added to your cart while I was clearing it.'
        : 'Your cart is empty.', 'cart')
    }
    if (plan.action === 'track' || plan.action === 'cancel') {
      const order = await call(plan.action === 'track' ? 'track_order' : 'cancel_order', { order_id: plan.target })
      return say(`Your order is ${statusText(order.status)}.`, order.status === 'CANCELLED' ? 'cancelled' : 'tracking')
    }
    if (plan.action === 'remove') {
      const matches = cart.items.filter((line) => normalize(line.name).includes(normalize(plan.target ?? '')))
      if (matches.length !== 1) return say('Which dish should I remove from your cart?', 'clarify')
      const result = await call('add_to_cart', { dish_id: matches[0].id, quantity: 0, mode: 'set' })
      if (result.items.length && recoveryAction) return say('I removed that dish. Which allergens should I check before we review your cart?', 'clarify')
      if (result.items.length) return await preview()
      state.lastFilters = undefined
      return say('I removed that dish. Your cart is empty.', 'cart')
    }

    const filters = plan.filters ?? {}
    if (plan.action === 'browse' && declared.known.length && !filters.diet && !cart.items.length &&
      !filters.cuisine && !filters.query && !filters.restaurant && filters.max_total === undefined &&
      !state.lastFilters?.cuisine && !state.lastFilters?.query) {
      return say(`I’ll avoid ${declared.known.join(', ')}. What dish or cuisine are you in the mood for?`, 'clarify')
    }
    const prior = state.lastFilters ?? {}
    const restrictions = rules({ ...prior, ...filters })
    if (prior.allergens || filters.allergens) {
      restrictions.allergens = [...new Set([...(prior.allergens ?? []), ...(filters.allergens ?? [])])]
    }
    const conflicts = cart.items.filter((line) =>
      !safeDish(line, user, { ...restrictions, diet: stricterDiet(chatRules.diet, restrictions.diet),
        allergens: [...exclusions, ...(restrictions.allergens ?? [])] }))
    if (conflicts.length && cart.items.length > 1 && ['browse', 'find', 'quantity'].includes(plan.action)) {
      return say(`${conflicts.map((line) => line.name).join(', ')} conflicts with what you asked me to avoid. Remove or swap the affected dish before adding anything else.`, 'clarify')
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
        return say(`Your cart already totals ${money(cart.total)}. Which item would you like to remove or swap to stay within ${money(maxTotal)}?`, 'clarify')
      }
      if (!cuisine && !restaurant && !query && !Object.values(restrictions).some((value) => value !== undefined)) {
        return say('What dish or cuisine should I search for?', 'clarify')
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
        return say(`I couldn’t find a match within ${money(remaining)}. Would you like to try a different cuisine or change your budget?`, 'no_match')
      }
      const options = { version: cart.version, items, input: {
        ...cartRules({ ...restrictions, max_total: maxTotal }), quantity, replace_dish_id: replacement?.id,
      } }
      const intro = replacement
        ? `Pick a replacement for ${replacement.name} that fits your restrictions and ${money(maxTotal)} budget.`
        : `Here are ${cuisine ? `${result.restaurants[0].cuisine} ` : ''}options within ${money(remaining)}. Pick one to add to your cart.`
      return showOptions(options, intro)
    }
    if (plan.action === 'quantity' || plan.action === 'swap') {
      const lines = cart.items.filter((line) => !plan.target || normalize(line.name).includes(normalize(plan.target)))
      if (lines.length !== 1) return say('Which dish in your cart would you like to change?', 'clarify')
      const line = lines[0]
      if (plan.action === 'quantity') {
        if (!plan.quantity) return say('How many portions would you like?', 'clarify')
        const nextTotal = Math.round((cart.total - line.line_total + line.price * plan.quantity) * 100) / 100
        const cap = restrictions.max_total ?? user.budget
        const change = { ...cartRules(restrictions), dish_id: line.id, quantity: plan.quantity, mode: 'set' }
        if (nextTotal > cap) {
          state.offer = { version: cart.version, input: { ...change, max_total: nextTotal },
            filters: { ...prior, ...filters, ...restrictions, max_total: nextTotal } }
          return say(`${plan.quantity} portions would bring your cart to ${money(nextTotal)}, above your ${money(cap)} limit. Shall I raise the limit to ${money(nextTotal)} for this order?`, 'budget_offer')
        }
        await call('add_to_cart', change)
      } else {
        const swaps = { ...rules(prior), ...filters, quantity: line.quantity,
          max_total: filters.max_total ?? prior.max_total ?? user.budget }
        if (filters.max_spice) swaps.max_spice = Math.min(filters.max_spice, line.spice_level - 1)
        if (swaps.max_spice !== undefined && swaps.max_spice < 1) {
          return say('That dish already has the lowest spice level. What would you like instead?', 'clarify')
        }
        if (plan.spicier) {
          swaps.min_spice = line.spice_level + 1
          if (swaps.min_spice > 5) return say('That dish already has the highest spice level.', 'no_match')
        }
        const available = await call('search_restaurants', swaps)
        const replacement = available.restaurants.flatMap((r) => r.dishes).find((dish) => dish.id !== line.id)
        if (!replacement) return say(plan.spicier
          ? 'I couldn’t find a spicier dish within your limits, so I kept the cart as it was.'
          : 'I couldn’t find a matching replacement. What would you like to change about the request?', 'no_match')
        await call('add_to_cart', { ...cartRules(swaps), dish_id: replacement.id, replace_dish_id: line.id,
          quantity: line.quantity, mode: 'add' })
      }
      state.lastFilters = { ...prior, ...filters }
      return await preview()
    }

    const quantity = plan.quantity ?? 1
    const maxTotal = filters.max_total ?? prior.max_total ?? user.budget
    const request = definitions.search_restaurants.input.parse({ ...rules(prior), ...filters, quantity, max_total: maxTotal })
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
          state.offer = { version: cart.version, input: { ...cartRules(filters), dish_id: option.id, quantity }, filters: { ...prior, ...filters } }
          return say(`I couldn’t find a match within your restrictions. Would you like ${quantity} × ${option.name} for ${money(option.price * quantity)} instead?`, 'alternative')
        }
      }
      if (filters.restaurant) return say('I couldn’t find an open match from that restaurant. Which other restaurant or cuisine would you like?', 'clarify')
      return say('I couldn’t find a dish that fits those limits. Which preference would you like to adjust?', 'no_match')
    }
    await call('add_to_cart', { ...cartRules(filters), dish_id: dish.id, quantity, review_large_order: large })
    state.lastFilters = { ...prior, ...filters }
    return await preview()
  } catch (error) {
    if (!(error instanceof AppError)) throw error
    return say(error.message, 'rejected')
  }
}
