import { readFileSync } from 'node:fs'

export const cities = {
  Bengaluru: [12.9716, 77.5946], Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209], Hyderabad: [17.385, 78.4867],
  Chennai: [13.0827, 80.2707], Pune: [18.5204, 73.8567],
}

const root = process.env.TWIGGY_DATA_DIR
const read = (name) => JSON.parse(readFileSync(root
  ? `${root}/${name}.json`
  : new URL(`../dataset/twiggy_genie_v1/${name}.json`, import.meta.url), 'utf8'))

export const restaurants = read('restaurants').map(({ id, name, city, cuisine, lat, lng, rating, is_open, price_band }) =>
  ({ id, name, city, cuisine, lat, lng, rating, is_open, price_band }))
export const dishes = read('dishes')
const taggedAllergens = new Set(dishes.flatMap((dish) => dish.allergens))
taggedAllergens.add('fish')
export const restaurantById = new Map(restaurants.map((item) => [item.id, item]))
export const dishById = new Map(dishes.map((item) => [item.id, item]))

export const normalize = (text) => text.toLowerCase().trim().replace(/[-_]/g, ' ').replace(/\s+/g, ' ')
const aliases = {
  peanuts: 'peanut', groundnut: 'peanut', groundnuts: 'peanut', milk: 'dairy', lactose: 'dairy',
  moongfali: 'peanut', 'मूंगफली': 'peanut', doodh: 'dairy', 'दूध': 'dairy',
  eggs: 'egg', anda: 'egg', 'अंडा': 'egg', prawns: 'shellfish', prawn: 'shellfish', shrimp: 'shellfish', soya: 'soy',
  'tree nuts': 'tree_nut', 'tree nut': 'tree_nut', 'tree_nut': 'tree_nut', cashew: 'tree_nut',
  cashews: 'tree_nut', almond: 'tree_nut', almonds: 'tree_nut', wheat: 'gluten', barley: 'gluten',
}
export function allergenKeys(text) {
  const key = normalize(text)
  if (key === 'nut' || key === 'nuts') return ['peanut', 'tree_nut']
  return [Object.hasOwn(aliases, key) ? aliases[key] : key]
}

export const hasAllergenTag = (allergen) => taggedAllergens.has(allergen)

const absentAllergens = new Set(['none', 'no', 'nil', 'na', 'n/a', 'nothing'])
export const cleanProfileAllergens = (values) => values.filter((value) => !absentAllergens.has(normalize(value)))

const dietOrder = ['nonveg', 'eggetarian', 'veg', 'jain']
export const stricterDiet = (a, b) => dietOrder[Math.max(dietOrder.indexOf(a), dietOrder.indexOf(b))]

export function safeDish(dish, profile, extra = {}) {
  const diets = [profile.diet, extra.diet]
  if (diets.includes('jain') && (dish.veg_type !== 'veg' || !dish.jain_friendly)) return false
  if (diets.includes('veg') && dish.veg_type !== 'veg') return false
  if (diets.includes('eggetarian') && dish.veg_type === 'nonveg') return false
  const exclusions = new Set([...cleanProfileAllergens(profile.allergens), ...(extra.allergens ?? [])].flatMap(allergenKeys))
  const ingredients = new Set(dish.allergens.flatMap(allergenKeys))
  if (dish.veg_type === 'egg' || /\begg\b/i.test(dish.name)) ingredients.add('egg')
  if (/\b(prawn|shrimp|crab|lobster)s?\b/i.test(dish.name)) ingredients.add('shellfish')
  if (/\bfish\b/i.test(dish.name)) ingredients.add('fish')
  return [...exclusions].every((ingredient) => taggedAllergens.has(ingredient) && !ingredients.has(ingredient))
}

export function deliveryEta(dish, restaurant, profile) {
  const [lat, lng] = profile.coordinates ?? cities[profile.city]
  const radians = Math.PI / 180
  const latDelta = (restaurant.lat - lat) * radians
  const lngDelta = (restaurant.lng - lng) * radians
  const chord = Math.sin(latDelta / 2) ** 2 +
    Math.cos(lat * radians) * Math.cos(restaurant.lat * radians) * Math.sin(lngDelta / 2) ** 2
  const kilometers = 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, chord)))
  return dish.prep_minutes + 5 + Math.ceil(kilometers * 2.4)
}
