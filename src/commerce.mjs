import { randomUUID } from 'node:crypto'
import { profile as profileSchema } from './schemas.mjs'
import { allergenKeys, dishes, restaurants, restaurantById, dishById, safeDish, deliveryEta, normalize, stricterDiet } from './catalog.mjs'
import { AppError, clearChatRules, digest, opaque, readChatRules, saveChatRules, transaction } from './store.mjs'

const maxCartDishes = 20
const allergenNotice = "Based on the menu's allergen labels. We can't check for traces from the kitchen."
const statuses = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']
const money = (amount) => `₹${amount.toLocaleString('en-IN')}`
const requiresSecondConfirmation = (total, budget) => total > 2000 || total > budget
const matches = (name, query) => !query || normalize(query).split(' ').every((word) => normalize(name).includes(word))
const relativeRating = (first, second) => second.rating - first.rating || first.price - second.price
const openRestaurant = (restaurant) => {
  if (restaurant.is_open !== true) throw new AppError('RESTAURANT_CLOSED', 'This restaurant is closed.')
}
const publicRestaurant = ({ lat, lng, ...restaurant }) => restaurant
const timeouts = [0, 5000, 12000, 25000, 45000]

export function makeCommerce(db, { now = Date.now, confirmationTtl = 120000 } = {}) {
  function getUser(id) {
    const row = db.prepare('SELECT profile, cart FROM users WHERE id = ?').get(id)
    if (!row) throw new AppError('UNAUTHORIZED', 'Sign in to continue.', 401)
    const account = JSON.parse(row.profile)
    const chat = readChatRules(db, id)
    const profile = { ...account, diet: stricterDiet(account.diet, chat.diet), uncheckedAllergens: chat.uncheckedAllergens ?? [],
      allergens: [...account.allergens, ...chat.allergens] }
    return { account, profile, chat, cart: JSON.parse(row.cart) }
  }

  function getRestaurant(id) {
    const restaurant = restaurantById.get(id)
    if (!restaurant) throw new AppError('NOT_FOUND', 'Restaurant not found.', 404)
    return restaurant
  }

  const enrich = (dish, profile) =>
    ({ ...dish, eta_minutes: deliveryEta(dish, getRestaurant(dish.restaurant_id), profile) })

  function getMatches(restaurant, profile, filters) {
    return dishes.filter((dish) => dish.restaurant_id === restaurant.id && safeDish(dish, profile, filters) &&
      (filters.veg === undefined || filters.veg === (dish.veg_type === 'veg')) &&
      matches(dish.name, filters.query) && dish.price <= (filters.max_price ?? Infinity) &&
      dish.price * (filters.quantity ?? 1) <= (filters.max_total ?? Infinity) &&
      dish.rating >= (filters.min_dish_rating ?? 0) && dish.spice_level >= (filters.min_spice ?? 1) &&
      dish.spice_level <= (filters.max_spice ?? 5) &&
      (!filters.light || /salad|sprouts|khichdi|idli|upma/i.test(dish.name)))
      .map((dish) => enrich(dish, profile)).filter((dish) => dish.eta_minutes <= (filters.max_eta ?? Infinity))
      .sort(relativeRating)
  }

  function view(profile, cart) {
    const items = cart.items.map(({ dish_id, quantity }) => {
      const dish = enrich(dishById.get(dish_id), profile)
      return { ...dish, quantity, line_total: Math.round(dish.price * quantity * 100) / 100,
        restaurant_name: getRestaurant(dish.restaurant_id).name }
    })
    return { items, total: items.reduce((sum, item) => sum + Math.round(item.line_total * 100), 0) / 100,
      eta_minutes: items.length ? Math.max(...items.map((item) => item.eta_minutes)) : null,
      version: cart.version, currency: 'INR', ...(profile.address ? { address: profile.address } : {}),
      ...(items.length && (profile.allergens.length || cart.constraints.allergens?.length || profile.uncheckedAllergens.length)
        ? { allergen_notice: allergenNotice + (profile.uncheckedAllergens.length ?
          ` ${profile.uncheckedAllergens.join(', ')} wasn't checked because the menu doesn't label it.` : '') } : {}),
      ...(items.length && profile.uncheckedAllergens.length ? { unchecked_allergens: profile.uncheckedAllergens } : {}) }
  }

  function checkCart(profile, cart) {
    const summary = view(profile, cart)
    if (summary.items.length && cart.constraints.allergy_pending) {
      throw new AppError('ALLERGY_UNCONFIRMED', 'Which allergens should I avoid before reviewing your cart?')
    }
    for (const dish of summary.items) {
      const restaurant = getRestaurant(dish.restaurant_id)
      openRestaurant(restaurant)
      if (restaurant.city !== profile.city) throw new AppError('WRONG_CITY', 'This kitchen cannot deliver to your city.')
      if (!safeDish(dish, profile, cart.constraints)) {
        throw new AppError('UNSAFE_DISH', 'This dish conflicts with your diet or allergen restrictions.')
      }
    }
    const { max_total, max_eta, review_large_order } = cart.constraints
    const limit = max_total ?? profile.budget
    if (summary.total > limit &&
      !(max_total === undefined && review_large_order && summary.total > 2000)) {
      throw new AppError('OVER_BUDGET', `This cart would total ${money(summary.total)}, above your ${money(limit)} limit.`)
    }
    if (summary.eta_minutes > (max_eta ?? Infinity)) {
      throw new AppError('ETA_EXCEEDED', 'This cart exceeds the delivery time limit.')
    }
    return summary
  }

  function mergeConstraints(previous, input) {
    const next = { ...previous }
    if (input.allergens) next.allergens = [...new Set([...(previous.allergens ?? []), ...input.allergens])]
    if (input.diet) next.diet = stricterDiet(input.diet, next.diet)
    for (const key of ['max_total', 'max_eta', 'review_large_order']) {
      if (input[key] !== undefined) next[key] = input[key]
    }
    return next
  }

  function saveCart(id, cart) {
    db.prepare('UPDATE users SET cart = ? WHERE id = ?').run(JSON.stringify(cart), id)
    db.prepare('DELETE FROM confirmations WHERE user_id = ?').run(id)
  }

  function confirmation(id, version, stage) {
    const token = opaque()
    const expires = now() + confirmationTtl
    db.prepare('DELETE FROM confirmations WHERE user_id = ?').run(id)
    db.prepare('INSERT INTO confirmations VALUES (?, ?, ?, ?, ?)')
      .run(digest(token), id, version, expires, stage)
    return { confirmation_id: token, expires_at: new Date(expires).toISOString() }
  }

  function readOrder(id, orderId) {
    const row = orderId
      ? db.prepare('SELECT * FROM orders WHERE user_id = ? AND id = ?').get(id, orderId)
      : db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created DESC, rowid DESC LIMIT 1').get(id)
    if (!row) throw new AppError('ORDER_NOT_FOUND', 'Order not found.', 404)
    const index = timeouts.findLastIndex((threshold) => Math.max(0, now() - row.created) >= threshold)
    return { ...JSON.parse(row.snapshot), order_id: row.id, placed_at: new Date(row.created).toISOString(),
      status: row.cancelled ? 'CANCELLED' : statuses[index] }
  }

  return {
    profile: (id) => getUser(id).account,
    updateProfile(id, changes) {
      return transaction(db, () => {
        const { account, cart } = getUser(id)
        const next = { ...account, ...changes }
        if ((next.address !== account.address || next.city !== account.city) && !Object.hasOwn(changes, 'coordinates')) {
          delete next.coordinates
        }
        const validated = profileSchema.parse({ ...next, address: next.address ?? undefined, coordinates: next.coordinates ?? undefined })
        db.prepare('UPDATE users SET profile = ? WHERE id = ?').run(JSON.stringify(validated), id)
        saveCart(id, { ...cart, version: cart.version + 1 })
        return validated
      })
    },
    cartAllergy(id) {
      const { cart, chat } = getUser(id)
      return { ...chat, pending: Boolean(cart.constraints.allergy_pending) }
    },
    rememberCartAllergy(id, { allergens, diet, unknown = [], acknowledge = false }, pending) {
      return transaction(db, () => {
        const { cart, chat } = getUser(id)
        const unknownNames = [...new Set([...(chat.pendingAllergens ?? []), ...unknown])]
        const rules = { allergens: [...new Set([...chat.allergens, ...allergens].flatMap(allergenKeys))],
          diet: stricterDiet(chat.diet, diet), pendingAllergens: acknowledge ? [] : unknownNames,
          uncheckedAllergens: [...new Set([...(chat.uncheckedAllergens ?? []), ...(acknowledge ? unknownNames : [])])] }
        pending ||= rules.pendingAllergens.length > 0
        const changed = rules.diet !== chat.diet || rules.allergens.length !== chat.allergens.length ||
          rules.pendingAllergens.length !== (chat.pendingAllergens?.length ?? 0) ||
          rules.uncheckedAllergens.length !== (chat.uncheckedAllergens?.length ?? 0)
        if (changed) saveChatRules(db, id, rules)
        if (changed || pending !== Boolean(cart.constraints.allergy_pending)) {
          saveCart(id, { ...cart, constraints: { ...cart.constraints, allergy_pending: pending }, version: cart.version + 1 })
        }
        return rules
      })
    },
    clearChat(id) {
      transaction(db, () => {
        const { cart, chat } = getUser(id)
        clearChatRules(db, id)
        if (chat.allergens.length || chat.diet || chat.uncheckedAllergens?.length || cart.constraints.allergy_pending) {
          const { allergy_pending, ...constraints } = cart.constraints
          saveCart(id, { ...cart, constraints, version: cart.version + 1 })
        }
      })
    },
    search_restaurants(id, input) {
      const { profile, cart } = getUser(id)
      if (cart.constraints.allergy_pending) return { restaurants: [] }
      const allergens = [...(cart.constraints.allergens ?? []), ...(input.allergens ?? [])]
      const results = restaurants.filter((r) => r.city === profile.city && r.is_open &&
        matches(r.name, input.restaurant) && matches(r.cuisine, input.cuisine) && r.rating >= (input.min_rating ?? 0))
        .map((r) => ({ ...publicRestaurant(r), dishes: getMatches(r, profile,
          { ...input, allergens, diet: input.diet === 'jain' ? 'jain' : input.veg ? 'veg' : input.diet }).slice(0, 5) }))
        .filter((r) => r.dishes.length)
        .sort((a, b) => relativeRating(a.dishes[0], b.dishes[0]) || b.rating - a.rating)
      return { restaurants: results.slice(0, input.limit) }
    },
    get_menu(id, input) {
      const { profile, cart } = getUser(id)
      const restaurant = getRestaurant(input.restaurant_id)
      if (cart.constraints.allergy_pending) return { restaurant: publicRestaurant(restaurant), dishes: [] }
      const allergens = [...(cart.constraints.allergens ?? []), ...(input.allergens ?? [])]
      return { restaurant: publicRestaurant(restaurant), dishes: getMatches(restaurant, profile, { ...input, allergens }) }
    },
    view_cart(id) {
      const { profile, cart } = getUser(id)
      return view(profile, cart)
    },
    add_to_cart(id, input) {
      return transaction(db, () => {
        const { profile, cart } = getUser(id)
        if (!dishById.has(input.dish_id)) throw new AppError('NOT_FOUND', 'Dish not found.', 404)
        if (input.quantity === 0 && input.mode !== 'set') throw new AppError('INVALID_QUANTITY', 'Use set mode to remove a line.')
        if (input.replace_dish_id && !cart.items.some((item) => item.dish_id === input.replace_dish_id)) {
          throw new AppError('CART_LINE_NOT_FOUND', 'The dish to replace is no longer in your cart.', 409)
        }
        const items = cart.items.filter((item) => item.dish_id !== input.replace_dish_id)
        const previous = items.find((item) => item.dish_id === input.dish_id)
        const quantity = input.quantity + (input.mode === 'add' ? previous?.quantity ?? 0 : 0)
        if (quantity > 30) throw new AppError('INVALID_QUANTITY', 'A line can contain up to 30 portions.')
        const next = { items: items.filter((item) => item.dish_id !== input.dish_id),
          constraints: mergeConstraints(cart.constraints, input), version: cart.version + 1 }
        if (quantity) next.items.push({ dish_id: input.dish_id, quantity })
        if (next.items.length > maxCartDishes && next.items.length > cart.items.length) {
          throw new AppError('CART_LIMIT', `Your cart can hold up to ${maxCartDishes} different dishes. Remove a dish before adding another.`)
        }
        if (!next.items.length) {
          next.constraints = { allergens: next.constraints.allergens, allergy_pending: next.constraints.allergy_pending }
        }
        const result = quantity === 0 && !input.replace_dish_id ? view(profile, next) : checkCart(profile, next)
        saveCart(id, next)
        return result
      })
    },
    preview_order(id, input) {
      return transaction(db, () => {
        const { profile, cart } = getUser(id)
        if (!cart.items.length) throw new AppError('EMPTY_CART', 'Add a dish before previewing the order.')
        cart.constraints = mergeConstraints(cart.constraints, input)
        const result = checkCart(profile, cart)
        saveCart(id, cart)
        return { ...result, ...confirmation(id, cart.version, 1),
          requires_second_confirmation: requiresSecondConfirmation(result.total, profile.budget),
          above_default_budget: result.total > profile.budget }
      })
    },
    place_order(id, input) {
      return transaction(db, () => {
        const { profile, cart } = getUser(id)
        const key = db.prepare('SELECT * FROM confirmations WHERE token_hash = ? AND user_id = ?')
          .get(digest(input.confirmation_id), id)
        if (!key || key.expires <= now() || key.version !== cart.version || !cart.items.length) {
          throw new AppError('INVALID_CONFIRMATION', 'Preview the current cart to get a fresh confirmation.', 409)
        }
        const summary = checkCart(profile, cart)
        if (requiresSecondConfirmation(summary.total, profile.budget) && key.stage === 1) {
          const reason = summary.total > 2000 ? '₹2,000' : `your ${money(profile.budget)} default budget`
          return { status: 'RECONFIRMATION_REQUIRED', ...confirmation(id, cart.version, 2),
            total: summary.total, allergen_notice: summary.allergen_notice,
            message: `This total is above ${reason}. Ask the user for a second confirmation.` }
        }
        const orderId = randomUUID()
        db.prepare('INSERT INTO orders (id, user_id, created, snapshot, confirmation_hash) VALUES (?, ?, ?, ?, ?)')
          .run(orderId, id, now(), JSON.stringify({ items: summary.items, total: summary.total, eta_minutes: summary.eta_minutes, address: summary.address }), key.token_hash)
        saveCart(id, { items: [], constraints: {}, version: cart.version + 1 })
        return readOrder(id, orderId)
      })
    },
    orderForConfirmation(id, confirmationId) {
      const order = db.prepare('SELECT id FROM orders WHERE user_id = ? AND confirmation_hash = ?')
        .get(id, digest(confirmationId))
      return order ? readOrder(id, order.id) : null
    },
    recentOrders(id, limit = 20) {
      return db.prepare('SELECT id FROM orders WHERE user_id = ? AND cancelled = 0 ORDER BY created DESC, rowid DESC LIMIT ?')
        .all(id, limit).map((order) => readOrder(id, order.id))
    },
    activeOrder(id) {
      const candidate = db.prepare('SELECT id FROM orders WHERE user_id = ? AND cancelled = 0 ORDER BY created DESC, rowid DESC LIMIT 1').get(id)
      if (!candidate) return null
      const order = readOrder(id, candidate.id)
      return order.status === 'DELIVERED' ? null : order
    },
    track_order: (id, input) => readOrder(id, input.order_id),
    cancel_order(id, input) {
      return transaction(db, () => {
        const order = readOrder(id, input.order_id)
        if (['OUT_FOR_DELIVERY', 'DELIVERED'].includes(order.status)) {
          throw new AppError('TOO_LATE_TO_CANCEL', 'This order has already left the kitchen.', 409)
        }
        db.prepare('UPDATE orders SET cancelled = 1 WHERE id = ? AND user_id = ?').run(order.order_id, id)
        return readOrder(id, order.order_id)
      })
    },
  }
}
