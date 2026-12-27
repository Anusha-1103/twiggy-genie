import { allergenKeys, hasAllergenTag, normalize } from './catalog.mjs'

const allergyMarker = /\b(?:allergic|allerg(?:y|ies)|intoleran(?:t|ce))\b/
const requestBoundary = /[.!?;]|\s+but\s+|\s+and\s+(?=(?:i|we)\b)|\s+(?:(?:and|but|so)\s+)?(?:i\s+(?:want|would like|need)|i['’]d like|(?:can|could|may)\s+(?:i|you)\s+(?:have|get|find|show|order)\b|(?:please\s+)?(?:find|show|search|order|add|recommend|get me)\b)/
const ingredient = /^[\p{L}\p{M}]+(?:\s+[\p{L}\p{M}]+){0,2}$/u
const foodPreference = /^(?:(?:anything|something) )?(?:too |very )?(?:spicy|heavy|greasy|oily)(?: food| dishes?)?$/
export const avoidsSpicyFood = (text) => /\b(?:can['’]t|cannot|can not) (?:eat|have) (?:(?:anything|something) )?(?:too |very )?spicy\b/i.test(text)
const namesIn = (text) => text.split(/,|&|\band\b|\bor\b/)
  .map((name) => name.trim().replace(/\s+(?:please|for me|also)$/i, '')).filter(Boolean)

export function readAllergenNotice(message, awaiting = false) {
  const text = normalize(message)
  const known = new Set()
  const unknown = new Set()
  const clauses = text.split(requestBoundary).filter((clause) => clause.trim())
  let unclear = false

  for (const clause of clauses) {
    if (/\b(?:not allergic|no known allergies|have no allergies|don't have any allergies)\b/.test(clause)) continue
    const named = clause.match(/^\s*(?:mujhe\s+)?([\p{L}\p{M} ,]+?)\s+se\s+allergy\s+hai\b/u)?.[1] ??
      clause.match(/\b(?:allerg(?:ic|y|ies)|intoleran(?:t|ce))\s+to\s+(.+)/)?.[1] ??
      clause.match(/\b(?:have|has|got|with)\s+(?:(?:a|an|severe)\s+)*(.+?)\s+(?:allerg(?:y|ies)|intolerance)\b/)?.[1] ??
      clause.match(/^\s*([a-z ,]+?)\s+(?:allerg(?:y|ies)|intoleran(?:t|ce))\b/)?.[1] ??
      clause.match(/\b([a-z ,]+?)\s+nahi\s+chalega\b/)?.[1] ??
      clause.match(/\b(?:can['’]t|cannot|can not)\s+(?:eat|have)\s+(.+)/)?.[1]
    if (named && /^(?:(?:a|an|severe)(?:\s+|$))+$/.test(named.trim())) {
      unclear = true
      continue
    }
    if (named && !allergyMarker.test(clause) && foodPreference.test(named.trim())) continue
    if (!named && allergyMarker.test(clause)) unclear = true

    const excluded = clause.match(/\b(?:no|without|avoid)\s+(.+)/)?.[1]
    const free = clause.match(/\b(peanuts?|tree nuts?|nuts?|dairy|milk|doodh|lactose|eggs?|gluten|soy|fish|shellfish)\s+free\b/)?.[1]
    const list = namesIn((named ?? excluded ?? free ?? '')
      .split(/\s+(?:under|below|within|in)\s+(?:₹\s*|rs\.?\s*)?\d|\s+i(?:['’]m| am)\s+(?:vegetarian|veg|jain|nonveg|eggetarian)\b/)[0])
    const hasKnown = list.some((name) => allergenKeys(name).some(hasAllergenTag))
    if (!named && !hasKnown) continue
    if (!list.length || (named && !list[0].match(ingredient))) unclear = true
    for (const name of list) {
      // A comma may introduce a separate diet statement in a meal request.
      if (/^(?:i|we|i['’]m)\b/.test(name) && /\b(?:vegetarian|veg|jain|nonveg|eggetarian)\b/.test(name)) continue
      if (!ingredient.test(name)) {
        unclear = true
        continue
      }
      for (const key of allergenKeys(name)) (hasAllergenTag(key) ? known : unknown).add(key)
    }
  }

  if (awaiting && !known.size && !unknown.size && !unclear && clauses.length === 1 &&
    !/\b(?:cart|budget|yes|no|menu|cuisine|dish|want|order)\b/.test(text)) {
    const answers = namesIn(clauses[0].replace(/^(?:just|only)\s+/, ''))
    if (answers.length && answers.every((name) => ingredient.test(name) && allergenKeys(name).every(hasAllergenTag))) {
      for (const key of answers.flatMap(allergenKeys)) known.add(key)
    }
  }
  return { known: [...known], unknown: [...unknown], unclear: unclear || (awaiting && !known.size && !unknown.size) }
}

export function readAllergens(text) {
  const { known, unknown } = readAllergenNotice(text)
  return { known, unknown }
}

export function readDiet(message) {
  const text = normalize(message)
  if (/\bjain\b/.test(text)) return 'jain'
  if (/\beggetarian\b/.test(text)) return 'eggetarian'
  if (/\bnon ?veg(?:etarian)?\b/.test(text)) return 'nonveg'
  if (/\b(vegetarian|veg)\b/.test(text)) return 'veg'
}

export function readPersonalDiet(message) {
  const text = normalize(message)
  const diet = '(non ?veg(?:etarian)?|vegetarian|veg|jain|eggetarian)'
  const statement = text.match(new RegExp(`\\b(?:(?:i['’]m|i am|we['’]re|we are) (?:strictly )?(?:an? )?|(?:i|we) (?:only eat|eat only|follow) (?:an? )?)${diet}\\b`))?.[1] ??
    text.match(new RegExp(`\\b(?:main|mein) ${diet} (?:hoon|hun|hu)\\b`))?.[1]
  return statement && readDiet(statement)
}

const amount = '(\\d+(?:,\\d{3})*(?:\\.\\d{1,2})?)(?!\\d|[,.]\\d)'
const currency = '(?:₹|rs\\.?|inr)'
const budgetBefore = new RegExp(
  `\\b(?:under|below|less than|not more than|no more than|at most|up to|within|max(?:imum)?(?: budget)?|budget(?: of| is)?)\\s*[:=]?\\s*(?:${currency}\\s*)?${amount}\\b(?!\\s*(?:hours?|hrs?|h|minutes?|mins?|m)\\b)`, 'gi')
const budgetAfter = new RegExp(
  `(?:${currency}\\s*|\\b)${amount}\\s*(?:(?:rupees?|rs\\.?|inr)\\s*)?(?:max(?:imum)?|ke andar|se kam|tak)\\b`, 'gi')
const duration = /\b(?:(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b(?:\s+(?:and\s+)?(\d+)\s*(?:minutes?|mins?|m)\b)?|(\d+)\s*(?:minutes?|mins?|m)\b|half\s+(?:an?\s+)?hour\b)/gi

export function readBudget(text) {
  const matches = [...text.matchAll(budgetBefore), ...text.matchAll(budgetAfter)]
  return matches.length ? Math.min(...matches.map((match) => Number(match[1].replaceAll(',', '')))) : undefined
}

export function readMaxMinutes(text) {
  const matches = [...text.matchAll(duration)]
  if (!matches.length) return undefined
  return Math.min(...matches.map(([, hours, moreMinutes, minutes]) => {
    if (hours !== undefined) return Math.floor(Number(hours) * 60 + Number(moreMinutes ?? 0))
    return minutes === undefined ? 30 : Number(minutes)
  }))
}

const affirmativeReplies = new Set([
  'yes', 'yes please', 'yes, please', 'yes go ahead', 'yes, go ahead',
  'yes place it', 'yes, place it', 'yes place the order', 'yes, place the order',
  'yeah', 'yep', 'yup', 'ok', 'okay', 'sure', 'confirm', 'confirm order', 'place it', 'place the order', 'go ahead', 'yes do it',
  'haan', 'han', 'haan ji', 'ji haan', 'kar do', 'haan kar do', 'theek hai', 'हाँ',
])
const negativeReplies = new Set([
  'no', 'no thanks', 'no, thanks', 'nope', 'not now', "don't order", 'dont order',
  'stop', 'abort', 'nahi', 'rehne do', 'नहीं',
])

export function readReply(text) {
  const reply = text.trim().toLowerCase().replace(/’/g, "'")
    .replace(/\s+/g, ' ').replace(/[.!।]+$/, '').trim()
  if (affirmativeReplies.has(reply)) return 'yes'
  if (negativeReplies.has(reply)) return 'no'
  return 'other'
}

export function detectLanguage(text, previous = 'en') {
  if (/\p{Script=Devanagari}/u.test(text)) return 'hi'
  if (/\b(?:kuch|kaunsa|kaunsi|chahiye|kar\s+do|nahi|teekha|tikha|ke\s+andar|se\s+kam|doodh|mujhe|wala|namaste)\b/i.test(text)) return 'hinglish'
  if (/\b(?:please|i want|show me|order something|what can you|are you)\b/i.test(text)) return 'en'
  return previous
}
