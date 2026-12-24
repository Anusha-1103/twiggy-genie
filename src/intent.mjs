import { z } from 'zod'
import { dishes, restaurants, normalize } from './catalog.mjs'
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
const allergenWords = 'tree nuts?|groundnuts?|peanuts?|nuts|shellfish|prawns?|shrimp|eggs?|dairy|milk|soy[a]?|gluten|wheat|sesame|mustard|fish|cashews?|almonds?'
const allergenPattern = new RegExp(`\\b(?:no |without |allergic to |avoid )((?:${allergenWords})\\b(?:\\s*(?:,|and|or)\\s*(?:${allergenWords})\\b)*)|\\b(${allergenWords})[- ]free\\b`, 'gi')
const allergenToken = new RegExp(`\\b(${allergenWords})\\b`, 'gi')
const dishesIn = (text) => dishNames.find((name) => text.includes(name)) ??
  text.match(/\b(chicken biryani|paneer biryani|prawn curry|egg fried rice|biryani|dosa|paneer|noodles|pizza|salad|vada pav)\b/)?.[0]

export function parseIntent(message, context) {
  const text = normalize(message)
  const filters = {}
  let quantity = quantityOf(text.match(/\b(?:make it|for|quantity(?: to)?|x) (\d+|one|two|three|four|five|six|ek|do|teen)\b/)?.[1]) ??
    quantityOf(text.match(/\b(?:order|get me|add|give me)\s*(\d+|one|two|three|four|five|six)\s+[a-z]/)?.[1]) ?? 1
  quantity = Math.max(1, Math.min(30, quantity))
  const maxTotal = text.match(/\b(?:under|below|up to|max(?:imum)?|budget(?: of| is)?|within)\s*(?:₹|rs\.?\s*)?(\d+(?:,\d{3})*)\b(?!\s*(?:min|minute))/)
  const eta = text.match(/\b(\d+)\s*(?:minutes?|mins?)\b/)
  if (maxTotal) filters.max_total = Number(maxTotal[1].replaceAll(',', ''))
  if (eta) filters.max_eta = Number(eta[1])
  const exclusions = Array.from(text.matchAll(allergenPattern))
    .flatMap((match) => Array.from((match[1] ?? match[2]).matchAll(allergenToken), (token) => token[1]))
  if (exclusions.length) filters.allergens = exclusions
  if (/\bjain\b/.test(text)) filters.diet = 'jain'
  else if (/\beggetarian\b/.test(text)) filters.diet = 'eggetarian'
  else if (/\b(vegetarian|veg)\b/.test(text) && !/\bnon ?veg(?:etarian)?\b/.test(text)) filters.diet = 'veg'
  if (/less spicy|mild|not spicy/.test(text)) filters.max_spice = 2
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
  if (/\bcancel\b.*\border\b|^cancel my order/.test(text)) {
    return { action: 'cancel', target: message.match(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/i)?.[0] }
  }
  if (/\b(?:show|view|open|what is in|what.s in|check)\b.*\bcart\b/.test(text)) return { action: 'cart' }
  if (/^remove\b/.test(text)) return { action: 'remove', target: text.replace(/^remove (?:the )?/, '').replace(/ from (?:my |the )?cart$/, '') }
  if (/\b(swap|replace|less spicy)\b/.test(text) && (context.hasCart || /swap|replace/.test(text))) {
    const target = text.match(/(?:swap|replace) (?:the )?(.+?) (?:for|with) /)?.[1]
    const replacement = text.match(/(?:for|with) (.+)$/)?.[1]
    if (replacement && dishesIn(replacement)) filters.query = dishesIn(replacement)
    return { action: 'swap', filters, target: /^(?:it|that|this)$/.test(target ?? '') ? undefined : target }
  }
  if (/\bmake (?:it|that)\b|\bchange (?:the )?quantity\b/.test(text)) {
    return { action: 'quantity', filters, quantity, target: dishesIn(text) }
  }
  const query = dishesIn(text)
  if (query) filters.query = query
  if (Object.keys(filters).length || /\b(lunch|dinner|breakfast|snack)\b/.test(text)) {
    return { action: 'find', filters, quantity }
  }
  return { action: 'clarify', question: 'What dish or cuisine are you in the mood for?' }
}

export async function planIntent(message, context, config) {
  const local = parseIntent(message, context)
  if (!config?.key) return { plan: local, usage: { input: 0, output: 0, cost: 0, engine: 'local' } }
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
