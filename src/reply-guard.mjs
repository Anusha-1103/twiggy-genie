const genericQuestions = new Map([
  ['what would you like?', 'clarify'],
  ['what would you like to eat?', 'clarify'],
  ['what are you in the mood for?', 'clarify'],
  ['what dish or cuisine would you like?', 'clarify'],
  ['what dish or cuisine are you in the mood for?', 'clarify'],
  ['which dish or cuisine would you like?', 'clarify'],
  ['what cuisine would you like?', 'askCuisine'],
  ['which cuisine would you like?', 'askCuisine'],
  ['what dish would you like?', 'askDish'],
  ['which dish would you like?', 'askDish'],
  ['what is your budget?', 'askBudget'],
  ['what budget should i use?', 'askBudget'],
  ['how many portions would you like?', 'askPortions'],
  ['how soon would you like delivery?', 'askEta'],
  ['would you like a meal or a snack?', 'askMeal'],
  ['are you looking for a meal or a snack?', 'askMeal'],
])

export function safeQuestion(text) {
  if (typeof text !== 'string') return undefined
  const question = text.trim()
  if (question.length > 150) return undefined
  return genericQuestions.get(question.toLowerCase())
}
