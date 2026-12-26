const genericQuestions = new Set([
  'what would you like?',
  'what would you like to eat?',
  'what are you in the mood for?',
  'what dish or cuisine would you like?',
  'what dish or cuisine are you in the mood for?',
  'which dish or cuisine would you like?',
  'what cuisine would you like?',
  'which cuisine would you like?',
  'what dish would you like?',
  'which dish would you like?',
  'what is your budget?',
  'what budget should i use?',
  'how many portions would you like?',
  'how soon would you like delivery?',
  'would you like a meal or a snack?',
  'are you looking for a meal or a snack?',
])

export function safeQuestion(text) {
  if (typeof text !== 'string') return undefined
  const question = text.trim()
  if (question.length > 150) return undefined
  // Generic, fact-free questions can pass through. Menu and order facts need a tool result.
  return genericQuestions.has(question.toLowerCase()) ? question : undefined
}
