import { z } from 'zod'
import { cities, cleanProfileAllergens } from './catalog.mjs'

export const diet = z.enum(['veg', 'jain', 'eggetarian', 'nonveg'])
export const allergens = z.array(z.string().trim().min(1).max(50)).max(25)
const money = z.number().positive().max(100000)
const rating = z.number().min(0).max(5)
const coordinates = z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)])
export const profile = z.object({
  diet, allergens: allergens.transform(cleanProfileAllergens), city: z.enum(Object.keys(cities)), budget: money.default(500),
  address: z.string().trim().min(4).max(300).optional(), coordinates: coordinates.optional(),
})
export const profileChanges = profile.extend({
  budget: money, address: profile.shape.address.nullable(), coordinates: coordinates.nullable(),
}).partial().strict()
export const credentials = z.object({
  email: z.email().max(254).transform((value) => value.toLowerCase()), password: z.string().min(8).max(128),
})
export const constraintFields = {
  diet: diet.optional(), allergens: allergens.optional(), max_total: money.optional(),
  max_eta: z.number().int().positive().max(180).optional(),
}
const id = z.string().min(1).max(80)
const dishQuery = {
  query: z.string().trim().max(100).optional(), min_spice: z.number().int().min(1).max(5).optional(),
  max_spice: z.number().int().min(1).max(5).optional(), max_price: money.optional(),
  min_dish_rating: rating.optional(), light: z.boolean().optional(),
}
const searchLimit = z.number().int().min(1).max(25).default(8)
const resultDish = z.object({
  id, restaurant_id: id, name: z.string(), veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(), spice_level: z.number(), allergens: z.array(z.string()),
  price: z.number(), prep_minutes: z.number(), rating: z.number(), eta_minutes: z.number(),
})
const restaurant = z.object({
  id, name: z.string(), city: z.string(), cuisine: z.string(), rating: z.number(),
  is_open: z.boolean(), price_band: z.number(),
})
// This metadata belongs to MCP replies, not to the REST or commerce payloads.
export function mcpOutput(schema) {
  return schema.extend({ ignored_arguments: z.array(z.string()).optional() })
}

const allergenNotice = z.string().optional()
const line = resultDish.extend({ quantity: z.number().int(), line_total: z.number(), restaurant_name: z.string() })
export const cart = z.object({
  items: z.array(line), total: z.number(), eta_minutes: z.number().nullable(),
  version: z.number(), currency: z.literal('INR'), allergen_notice: allergenNotice, address: z.string().optional(),
  unchecked_allergens: z.array(z.string()).optional(),
})
const order = z.object({
  order_id: id, status: z.enum(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']),
  placed_at: z.string(), total: z.number(), items: z.array(line), eta_minutes: z.number().nullable(), address: z.string().optional(),
})

export const definitions = {
  search_restaurants: {
    description: 'Find open restaurants and profile-safe dishes in the delivery city. Query matches dish names. Pass any explicit request budget and time limit.',
    input: z.object({ ...constraintFields, ...dishQuery, cuisine: z.string().max(100).optional(),
      restaurant: z.string().max(100).optional(), min_rating: rating.optional(), veg: z.boolean().optional(),
      quantity: z.number().int().min(1).max(30).default(1), limit: searchLimit }),
    output: z.object({ restaurants: z.array(restaurant.extend({ dishes: z.array(resultDish) })) }),
  },
  get_menu: {
    description: 'Return a restaurant and its profile-safe menu. Optional filters can further narrow it.',
    input: z.object({ restaurant_id: id, ...constraintFields, ...dishQuery }),
    output: z.object({ restaurant, dishes: z.array(resultDish) }),
  },
  add_to_cart: {
    description: 'Add a dish or edit a cart line. Mode set changes quantity, and mode set with quantity zero removes it. To swap atomically, pass replace_dish_id. Pass request restrictions on the first cart edit. Supply max_total only when the user stated a new cap. Set review_large_order only when the user expressly requested the quantity and the total exceeds ₹2,000.',
    input: z.object({ dish_id: id, quantity: z.number().int().min(0).max(30).default(1),
      mode: z.enum(['add', 'set']).default('add'), replace_dish_id: id.optional(), review_large_order: z.boolean().optional(),
      ...constraintFields }),
    output: cart,
  },
  view_cart: {
    description: 'See your cart items, total in INR, estimated delivery time and cart version.',
    input: z.object({}), output: cart,
  },
  preview_order: {
    description: 'Create a short-lived cart preview. Show the full preview to the user and wait for fresh consent before invoking place_order.',
    input: z.object(constraintFields),
    output: cart.extend({ confirmation_id: id, expires_at: z.string(), requires_second_confirmation: z.boolean(),
      above_default_budget: z.boolean() }),
  },
  place_order: {
    description: 'Use only after the user affirmatively approves the current preview. If a high-value review is returned, ask a second time and submit its new confirmation ID after fresh consent.',
    input: z.object({ confirmation_id: id }),
    output: z.object({ ...order.partial().shape, total: z.number(),
      status: z.enum([...order.shape.status.options, 'RECONFIRMATION_REQUIRED']),
      confirmation_id: id.optional(), expires_at: z.string().optional(), message: z.string().optional(), allergen_notice: allergenNotice }),
  },
  track_order: {
    description: 'Track one of your own orders. Omit the order ID for your last order.',
    input: z.object({ order_id: id.optional() }), output: order,
  },
  cancel_order: {
    description: 'Cancel one of your own orders before it leaves for delivery. Omit the order ID for your last order.',
    input: z.object({ order_id: id.optional() }), output: order,
  },
}
