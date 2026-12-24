import { AppError } from './store.mjs'
import { normalize } from './catalog.mjs'
import { parseIntent, planIntent } from './intent.mjs'
import { definitions } from './schemas.mjs'

const approved = /^(?:yes(?:,? (?:please|place (?:it|the order)))?|confirm(?: order)?|place the order|haan|han|हाँ|ji haan)[.! ]*$/i
const declined = /^(?:no(?: thanks)?|not now|don.t order|stop|abort|nahi)[.! ]*$/i
const money = (amount) => `₹${amount.toLocaleString('en-IN')}`
const describeItems = (cart) => cart.items.map((item) => `${item.quantity} × ${item.name}`).join(', ')
const statusText = (status) => status.toLowerCase().replaceAll('_', ' ')
const emptyUsage = { input: 0, output: 0, cost: 0, engine: 'local' }

function rules(filters) {
  const { diet, allergens, max_total, max_eta } = filters
  return { diet, allergens, max_total, max_eta }
}

export async function runTurn({ message, user, state, client, emit, planner }) {
  let usage = emptyUsage
  const say = (text, outcome) => ({ text, outcome, usage })
  async function call(name, args = {}) {
    emit('tool', { name, phase: 'running' })
    try {
      const result = await client.call(name, args)
      emit('tool', { name, phase: 'complete', summary: name === 'search_restaurants'
        ? `${result.restaurants.length} kitchens matched` : result.status ? statusText(result.status) : undefined })
      if (['view_cart', 'add_to_cart', 'preview_order'].includes(name)) {
        const { confirmation_id, ...cart } = result
        emit('cart', cart)
      }
      if (result.order_id) emit('order', result)
      return result
    } catch (error) {
      emit('tool', { name, phase: 'failed', summary: error instanceof AppError ? error.message : 'Tool unavailable' })
      throw error
    }
  }

  const text = message.trim()
  const pending = state.pending
  const offer = state.offer
  state.pending = undefined
  state.offer = undefined
  async function preview(filters = {}) {
    const result = await call('preview_order', rules(filters))
    state.pending = { id: result.confirmation_id, stage: 1 }
    const label = `${describeItems(result)} for ${money(result.total)}, arriving in about ${result.eta_minutes} minutes.`
    const warning = result.requires_second_confirmation
      ? ` This exceeds ₹2,000${result.above_default_budget ? ' and your default budget' : ''}. I’ll ask you to confirm the total again before placing it.`
      : result.above_default_budget ? ' This uses the budget you entered for this order.' : ''
    return say(`Your cart has ${label}${warning} Reply “yes” to confirm.`, 'preview')
  }

  try {
    if (approved.test(text)) {
      if (!pending && offer) {
        const cart = await call('view_cart')
        if (cart.version !== offer.version) return say('Your cart changed. What would you like to add now?', 'clarify')
        await call('add_to_cart', offer.input)
        state.lastFilters = offer.filters
        return await preview()
      }
      if (!pending) return say('Which cart would you like to review? Say “preview my cart” to see the current total.', 'clarify')
      const result = await call('place_order', { confirmation_id: pending.id })
      if (result.status === 'RECONFIRMATION_REQUIRED') {
        state.pending = { id: result.confirmation_id, stage: 2 }
        return say(`Please confirm again. The total is ${money(result.total)}. Reply “yes” a second time to place it.`, 'reconfirm')
      }
      state.lastFilters = undefined
      await call('view_cart')
      return say(`Order placed for ${money(result.total)}. You can track it here. Your order ID is ${result.order_id}.`, 'placed')
    }
    if (declined.test(text)) return say('Your cart is still here. Tell me what you’d like to change.', 'declined')
    if (/^(?:preview|review|checkout|check out)(?: my| the)?(?: cart| order)?[.!]?$/i.test(text)) return await preview()

    const cart = await call('view_cart')
    const context = { hasCart: cart.items.length > 0 }
    let plan
    try {
      const planned = await planIntent(text, context, planner)
      plan = planned.plan
      usage = planned.usage
    } catch {
      plan = parseIntent(text, context)
      usage = { ...emptyUsage, cost: null, engine: 'local_fallback' }
    }
    if (plan.action === 'clarify') return say(plan.question ?? 'What dish or cuisine would you like?', 'clarify')
    if (plan.action === 'cart') {
      return say(cart.items.length ? `Your cart has ${describeItems(cart)} for ${money(cart.total)}.` : 'Your cart is empty.', 'cart')
    }
    if (plan.action === 'track' || plan.action === 'cancel') {
      const order = await call(plan.action === 'track' ? 'track_order' : 'cancel_order', { order_id: plan.target })
      return say(`Your order is ${statusText(order.status)}.`, order.status === 'CANCELLED' ? 'cancelled' : 'tracking')
    }
    if (plan.action === 'remove') {
      const matches = cart.items.filter((line) => normalize(line.name).includes(normalize(plan.target ?? '')))
      if (matches.length !== 1) return say('Which dish should I remove from your cart?', 'clarify')
      const result = await call('add_to_cart', { dish_id: matches[0].id, quantity: 0, mode: 'set' })
      if (result.items.length) return await preview()
      state.lastFilters = undefined
      return say('I removed that dish. Your cart is empty.', 'cart')
    }

    const filters = plan.filters ?? {}
    const prior = state.lastFilters ?? {}
    if (plan.action === 'quantity' || plan.action === 'swap') {
      const lines = cart.items.filter((line) => !plan.target || normalize(line.name).includes(normalize(plan.target)))
      if (lines.length !== 1) return say('Which dish in your cart would you like to change?', 'clarify')
      const line = lines[0]
      if (plan.action === 'quantity') {
        if (!plan.quantity) return say('How many portions would you like?', 'clarify')
        if (line.price * plan.quantity > 2000 && !filters.max_total && !prior.max_total) {
          filters.review_large_order = true
        }
        await call('add_to_cart', { ...rules(filters), review_large_order: filters.review_large_order,
          dish_id: line.id, quantity: plan.quantity, mode: 'set' })
      } else {
        const swaps = { ...rules(prior), ...filters, quantity: line.quantity,
          max_total: filters.max_total ?? prior.max_total ?? user.budget }
        if (filters.max_spice) swaps.max_spice = Math.min(filters.max_spice, line.spice_level - 1)
        if (swaps.max_spice === 0) return say('That dish already has the lowest spice level. What would you like instead?', 'clarify')
        const available = await call('search_restaurants', swaps)
        const replacement = available.restaurants.flatMap((r) => r.dishes).find((dish) => dish.id !== line.id)
        if (!replacement) return say('I couldn’t find a matching replacement. What would you like to change about the request?', 'no_match')
        await call('add_to_cart', { ...rules(filters), dish_id: replacement.id, replace_dish_id: line.id,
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
          state.offer = { version: cart.version, input: { ...rules(filters), dish_id: option.id, quantity }, filters: { ...prior, ...filters } }
          return say(`I couldn’t find a match within your restrictions. Would you like ${quantity} × ${option.name} for ${money(option.price * quantity)} instead?`, 'alternative')
        }
      }
      if (filters.restaurant) return say('I couldn’t find an open match from that restaurant. Which other restaurant or cuisine would you like?', 'clarify')
      return say('I couldn’t find a dish that fits those limits. Which preference would you like to adjust?', 'no_match')
    }
    await call('add_to_cart', { ...rules(filters), dish_id: dish.id, quantity, review_large_order: large })
    state.lastFilters = { ...prior, ...filters }
    return await preview()
  } catch (error) {
    if (!(error instanceof AppError)) throw error
    if (error.code === 'INVALID_CONFIRMATION') {
      return say('That preview has expired or the cart changed. Say “preview my cart” to review it again.', 'expired')
    }
    return say(error.message, 'rejected')
  }
}
