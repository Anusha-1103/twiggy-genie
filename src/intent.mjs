import { z } from 'zod'
import { allergenKeys, dishes, hasAllergenTag, restaurants, normalize, stricterDiet } from './catalog.mjs'
import { readAllergens, readBudget, readDiet, readMaxMinutes } from './language.mjs'
import { definitions } from './schemas.mjs'

const filter = definitions.search_restaurants.input.partial()
const modelPlan = z.object({ action: z.enum(['find', 'quantity', 'swap', 'remove', 'clarify', 'track', 'cancel', 'cart']),
  filters: filter.optional(), quantity: z.number().int().min(1).max(30).optional(),
  target: z.string().max(100).optional(), question: z.string().max(150).optional() })

const dishNames = [...new Set(dishes.map((dish) => normalize(dish.name.split(' (')[0])))]
  .sort((a, b) => b.length - a.length)
const restaurantNames = restaurants.map((r) => normalize(r.name)).sort((a, b) => b.length - a.length)
const portions = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, ek: 1, do: 2, teen: 3 }
const quantityOf = (value) => value && (portions[value] ?? Number(value))
const dishesIn = (text) => dishNames.find((name) => text.includes(name)) ??
  text.match(/\b(chicken biryani|paneer biryani|prawn curry|egg fried rice|biryani|dosas?|paneer|noodles|pizza|salad|vada pav)\b/)?.[0]
    ?.replace(/^dosas$/, 'dosa')

function unlabelledIngredient(text) {
  const omitted = text.split(/\b(?:without|hold the|skip)\s+/).slice(1)
    .flatMap((part) => part.split(/[.,!?;]|\s+(?:under|within|below|in|please)\b/)[0].split(/\s+(?:and|or)\s+|&/))
    .map((part) => part.trim().replace(/^any\s+/, ''))
  return omitted.find((part) => /^[a-z]+(?: [a-z]+){0,2}$/.test(part) && !allergenKeys(part).every(hasAllergenTag)) ??
    text.match(/\bno\s+(onions?|garlic|honey)\b/)?.[1]
}

export function parseIntent(message, context) {
  const text = normalize(message)
  const filters = {}
  if (/^(?:please )?cancel (?:it|that)(?: please)?[.!]*$/.test(text)) return { action: 'cancel_reference' }
  if (/^(?:please )?(?:empty|clear) (?:my |the )?cart(?: please)?[.!]*$/.test(text)) return { action: 'empty_cart' }

  const unlabelled = unlabelledIngredient(text)
  if (unlabelled) {
    return { action: 'clarify', required: true, questionKind: 'cannotVerify', questionFacts: { ingredient: unlabelled } }
  }
  if (/\b(?:order|get me|add|give me|i want)\b/.test(text)) {
    const mentioned = text.split(/\s+(?:and|plus)\s+/)
      .filter((part) => !/^(?:no|without|avoid)\b/.test(part)).map(dishesIn).filter(Boolean)
    if (mentioned.length > 1) {
      return { action: 'clarify', required: true, questionKind: 'multiDish', questionFacts: { dishes: mentioned.join(' and ') } }
    }
  }
  const quantity = quantityOf(text.match(/\b(?:make it|make that|for|quantity(?: to)?|x) (\d+|one|two|three|four|five|six|ek|do|teen)\b/)?.[1]) ??
    quantityOf(text.match(/\b(?:order|get me|add|give me|i want)\s+(\d+|one|two|three|four|five|six)\s+[a-z]/)?.[1]) ?? 1
  if (quantity < 1 || quantity > 30) return { action: 'clarify', question: 'How many portions would you like? The supported range is 1 to 30 per dish.' }
  const maxTotal = readBudget(message)
  const eta = readMaxMinutes(message)
  if (maxTotal !== undefined) filters.max_total = maxTotal
  if (eta !== undefined) filters.max_eta = eta
  const exclusions = readAllergens(message).known
  const vegan = /\bvegan\b/.test(text) && !/\b(?:not|non) vegan\b/.test(text)
  if (vegan) exclusions.push('dairy', 'egg')
  if (exclusions.length) filters.allergens = exclusions
  const diet = stricterDiet(readDiet(message), vegan ? 'veg' : undefined)
  if (diet) filters.diet = diet
  if (/\b(?:less spicy|mild|not (?:too )?spicy|non spicy)\b|\b(?:don['’]t|do not) want (?:[a-z]+ ){0,2}spicy\b/.test(text)) filters.max_spice = 2
  else if (/\b(spicy|teekha|tikha)\b/.test(text)) filters.min_spice = 4
  if (/\blight\b/.test(text)) filters.light = true
  const cuisine = text.match(/\b(south indian|north indian|chinese|street food|desserts?|healthy|seafood)\b/)?.[0]
  if (cuisine) filters.cuisine = cuisine === 'dessert' ? 'desserts' : cuisine
  const restaurant = restaurantNames.find((name) => text.includes(name)) ??
    text.match(/\bfrom\s+([a-z][a-z ]+\s\d+)\b/)?.[1]
  if (restaurant) filters.restaurant = restaurant
  if (/\b(track|where is my|order status)\b/.test(text)) {
    return { action: 'track', target: message.match(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/i)?.[0] }
  }
  const orderId = message.match(/\b[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}\b/i)?.[0]
  const cancelText = orderId ? normalize(message.replace(orderId, 'order-id')) : text
  if (/^(?:please\s+|i (?:want|need) to\s+|(?:can|could|would) you\s+(?:please\s+)?)?cancel\s+(?:(?:my|the|last|latest|current)\s+){0,2}order(?:\s+order id)?(?:\s+please)?[.!?]*$/.test(cancelText)) {
    return { action: 'cancel', target: orderId }
  }
  if (/\bcancel\b.*\border\b/.test(text)) {
    return { action: 'clarify', question: 'To cancel your latest order, say “cancel my order”. You can include its order ID to cancel a specific one.' }
  }
  if (/\b(?:show|view|open|what is in|what.s in|check)\b.*\bcart\b/.test(text)) return { action: 'cart' }
  if (/^remove\b/.test(text)) return { action: 'remove', target: text.replace(/^remove (?:the )?/, '').replace(/ from (?:my |the )?cart$/, '') }
  const ordering = /^(?:please )?(?:order|get me|add|give me|i want(?! to (?:see|browse|compare)))\b/.test(text)
  const browsing = !ordering && (/\b(?:show me|what about|suggest|options?|which|kya hai|compare)\b/.test(text) ||
    /^(?:search|browse|look for)\b/.test(text))
  const spicier = /\b(spicier|more spicy)\b/.test(text) && !/\b(?:don['’]t|do not|not)\b/.test(text)
  if (!browsing && ((spicier || /\b(swap|replace|less spicy)\b/.test(text)) && (context.hasCart || /swap|replace/.test(text)))) {
    const target = text.match(/(?:swap|replace) (?:the )?(.+?) (?:for|with) /)?.[1]
    const replacement = text.match(/(?:for|with) (.+)$/)?.[1]
    if (replacement && dishesIn(replacement)) filters.query = dishesIn(replacement)
    return { action: 'swap', filters, spicier, vegan, target: /^(?:it|that|this)$/.test(target ?? '') ? undefined : target }
  }
  if (/\bmake (?:it|that)\b|\bchange (?:the )?quantity\b/.test(text)) {
    if (!/\b(?:make (?:it|that)|quantity(?: to)?) (?:[1-9]\d*|one|two|three|four|five|six|ek|do|teen)\b/.test(text)) {
      return { action: 'clarify', question: 'How many portions would you like? To take a dish out, use “remove” and the dish name.' }
    }
    return { action: 'quantity', filters, quantity, target: dishesIn(text) }
  }
  const query = dishesIn(text)
  if (query) filters.query = query
  const shortCuisine = filters.cuisine && text.startsWith(cuisine) && !query
  const newBudget = filters.max_total !== undefined && !query && !filters.cuisine && !filters.restaurant &&
    !/\b(order|get me|add|give me|something|lunch|dinner|breakfast|snack)\b/.test(text)
  if (browsing || (!ordering && (shortCuisine || newBudget))) return { action: 'browse', filters, quantity, vegan }
  if (!ordering && exclusions.length && !filters.diet && !query && !cuisine && !restaurant &&
    !/\b(lunch|dinner|breakfast|snack|something)\b/.test(text)) return { action: 'browse', filters, quantity }
  if (Object.keys(filters).length || /\b(lunch|dinner|breakfast|snack)\b/.test(text)) {
    return { action: 'find', filters, quantity, vegan }
  }
  return { action: 'clarify', question: 'What dish or cuisine are you in the mood for?' }
}

export async function planIntent(message, context, config) {
  const local = parseIntent(message, context)
  const localOnly = local.required || ['cancel_reference', 'empty_cart'].includes(local.action)
  if (!config?.key || localOnly || config.reserveCall?.() === false) {
    return { plan: local, usage: { input: 0, output: 0, cost: 0, engine: 'local' } }
  }
  const response = await fetch(`${config.url.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST', headers: { Authorization: `Bearer ${config.key}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(12000),
    body: JSON.stringify({
      model: config.model, temperature: 0, response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: [
        'Translate a food delivery message into JSON. Never place or approve orders.',
        'Shape: {action: find|quantity|swap|clarify|track|cancel|cart, filters?: {query,cuisine,restaurant,diet,allergens,max_total,max_eta,min_spice,max_spice,light}, quantity?: integer, target?: string, question?: string}.',
        'Use find for a concrete dish, cuisine, or useful constraint. Use one clarifying question if nothing narrows the choice.',
        'Only include max_total for a budget explicitly stated by the user. Use short literal dish or cuisine names. For quantity or swap, target is the original dish, if specified.',
      ].join(' ') }, { role: 'user', content: JSON.stringify({ message, hasCart: context.hasCart }) }],
    }),
  })
  if (!response.ok) throw new Error(`Planner endpoint returned HTTP ${response.status}`)
  const body = await response.json()
  const input = body.usage?.prompt_tokens ?? 0
  const output = body.usage?.completion_tokens ?? 0
  const usage = { input, output, cost: config.inputRate !== undefined && config.outputRate !== undefined
    ? (input * config.inputRate + output * config.outputRate) / 1e6 : null, engine: config.model }
  const result = modelPlan.safeParse(JSON.parse(body.choices[0].message.content))
  if (!result.success) return { plan: local, usage }
  const model = result.data
  if (model.filters) model.filters.max_total = local.filters?.max_total
  if (local.action !== 'clarify') {
    return { plan: { ...local, filters: { ...model.filters, ...local.filters,
      ...(model.filters?.allergens ? { allergens: [...new Set([...model.filters.allergens, ...(local.filters?.allergens ?? [])])] } : {}) } }, usage }
  }
  if (['cancel', 'remove'].includes(model.action)) return { plan: local, usage }
  return { plan: model, usage }
}
