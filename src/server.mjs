import express from 'express'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { cities, dishes, restaurants } from './catalog.mjs'
import { makeCommerce } from './commerce.mjs'
import { connectMcp, handleMcp } from './mcp.mjs'
import { runTurn } from './genie.mjs'
import { credentials, definitions, profile } from './schemas.mjs'
import { AppError, authenticate, createEvalUser, digest, login, openStore, signup } from './store.mjs'

const signupForm = credentials.extend({ profile: profile.extend({ address: z.string().trim().min(4).max(300) }) })
const chatForm = z.object({ message: z.string().trim().min(1).max(2000) })
const setSse = (res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' })
  res.flushHeaders()
  return (name, payload) => {
    if (!res.destroyed) res.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`)
  }
}

function limitRequests(max, windowMs) {
  const requests = new Map()
  return (req, res, next) => {
    const now = Date.now()
    if (requests.size > 3000) {
      for (const [key, value] of requests) if (value.expires <= now) requests.delete(key)
      if (requests.size > 3000 && !requests.has(req.ip)) return next(new AppError('RATE_LIMITED', 'Please try again later.', 429))
    }
    const current = requests.get(req.ip)
    const entry = current?.expires > now ? current : { count: 0, expires: now + windowMs }
    requests.set(req.ip, entry)
    if (++entry.count > max) return next(new AppError('RATE_LIMITED', 'Too many attempts. Please try again in a minute.', 429))
    next()
  }
}

export async function startServer(options = {}) {
  const db = await openStore(options.dbPath)
  const commerce = makeCommerce(db, options.commerce)
  const app = express()
  const states = new Map()
  const active = new Set()
  const allowEval = options.allowEval ?? process.env.ENABLE_EVAL_TOKENS !== 'false'
  const planner = options.planner ?? {
    key: process.env.LLM_API_KEY, url: process.env.LLM_BASE_URL ?? 'https://api.openai.com/v1',
    model: process.env.LLM_MODEL ?? 'gpt-4.1-mini',
    inputRate: process.env.LLM_INPUT_USD_PER_MILLION === undefined ? undefined : Number(process.env.LLM_INPUT_USD_PER_MILLION),
    outputRate: process.env.LLM_OUTPUT_USD_PER_MILLION === undefined ? undefined : Number(process.env.LLM_OUTPUT_USD_PER_MILLION),
  }
  const allowedOrigins = new Set((process.env.PUBLIC_ORIGINS ?? '').split(',').filter(Boolean))
  const authLimit = limitRequests(20, 60000)
  const evalLimit = limitRequests(150, 60000)
  let internalUrl

  app.disable('x-powered-by')
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    })
    if (req.path.startsWith('/api') || req.path === '/mcp') res.set('Cache-Control', 'no-store')
    next()
  })
  app.use(express.json({ limit: '32kb' }))
  function auth(req, res, next) {
    req.bearer = req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1]
    req.userId = authenticate(db, req.bearer)
    next()
  }

  app.get('/api/health', (req, res) => res.json({ status: 'ok', restaurants: restaurants.length, dishes: dishes.length }))
  app.get('/api/cities', (req, res) => res.json({ cities: Object.keys(cities) }))
  app.post('/api/auth/signup', authLimit, async (req, res) => res.status(201).json(await signup(db, signupForm.parse(req.body))))
  app.post('/api/auth/login', authLimit, async (req, res) => res.json(await login(db, credentials.parse(req.body))))
  app.post('/api/auth/logout', auth, (req, res) => {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(digest(req.bearer))
    commerce.clearChat(req.userId)
    states.delete(req.userId)
    res.status(204).end()
  })
  if (allowEval) app.post('/api/eval/token', evalLimit, (req, res) => res.json(createEvalUser(db, profile.parse(req.body))))
  app.get('/api/profile', auth, (req, res) => res.json(commerce.profile(req.userId)))

  for (const [tool, definition] of Object.entries(definitions)) {
    app.post(`/api/commerce/${tool}`, auth, (req, res) => {
      res.json(definition.output.parse(commerce[tool](req.userId, definition.input.parse(req.body ?? {}))))
    })
  }
  app.all('/mcp', (req, res, next) => {
    const origin = req.get('origin')
    if (origin && !allowedOrigins.has(origin) && origin !== internalUrl?.origin) {
      throw new AppError('BAD_ORIGIN', 'This request origin is not allowed.', 403)
    }
    next()
  }, auth, (req, res) => handleMcp(req, res, commerce))

  app.post('/api/chat', auth, async (req, res) => {
    const { message } = chatForm.parse(req.body)
    const { userId, bearer } = req
    if (active.has(userId)) throw new AppError('CHAT_BUSY', 'Wait for Genie to finish the previous message.', 409)
    active.add(userId)
    const emit = setSse(res)
    let client
    try {
      client = await connectMcp(new URL('/mcp', internalUrl), bearer)
      const state = states.get(userId) ?? {}
      state.updated = Date.now()
      states.set(userId, state)
      const turn = await runTurn({ message, user: commerce.profile(userId), state, client, emit, planner,
        allergy: commerce.cartAllergy(userId),
        rememberAllergy: (rules, pending) => commerce.rememberCartAllergy(userId, rules, pending) })
      for (const segment of turn.text.match(/\S+\s*/g) ?? []) emit('delta', { text: segment })
      emit('done', { outcome: turn.outcome, usage: turn.usage })
    } catch (error) {
      console.error('Chat failed:', error.message)
      emit('error', { message: 'Genie couldn’t finish this turn. Please try again.' })
    } finally {
      active.delete(userId)
      if (client) await client.close().catch(() => {})
      res.end()
    }
  })

  app.delete('/api/chat', auth, (req, res) => {
    if (active.has(req.userId)) throw new AppError('CHAT_BUSY', 'Wait for Genie to finish the previous message.', 409)
    commerce.clearChat(req.userId)
    states.delete(req.userId)
    res.status(204).end()
  })

  app.get('/api/orders/:orderId/events', auth, (req, res) => {
    const input = definitions.track_order.input.parse({ order_id: req.params.orderId })
    const initial = commerce.track_order(req.userId, input)
    const emit = setSse(res)
    let previous
    function push(order) {
      if (order.status !== previous) emit('order', order)
      previous = order.status
      if (['CANCELLED', 'DELIVERED'].includes(order.status)) res.end()
    }
    push(initial)
    if (res.writableEnded) return
    const interval = setInterval(() => push(commerce.track_order(req.userId, input)), 1200)
    res.on('close', () => clearInterval(interval))
  })

  app.use(express.static(fileURLToPath(new URL('../public/', import.meta.url))))
  app.use((req, res) => res.status(404).json({ code: 'NOT_FOUND', message: 'This route does not exist.' }))
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error)
    if (error instanceof AppError) return res.status(error.status).json({ code: error.code, message: error.message })
    if (error instanceof z.ZodError) {
      return res.status(400).json({ code: 'INVALID_INPUT', message: error.issues.map((issue) =>
        `${issue.path.join('.') || 'request'} ${issue.message}`).join('. ') })
    }
    if (error.status === 400 || error.status === 413) {
      return res.status(error.status).json({ code: 'INVALID_BODY', message: 'Expected a valid JSON request within the size limit.' })
    }
    console.error('Request failed:', error.message)
    return res.status(500).json({ code: 'SERVER_ERROR', message: 'Twiggy encountered a server error.' })
  })

  const host = options.host ?? process.env.HOST ?? '127.0.0.1'
  const port = options.port ?? Number(process.env.PORT ?? 3000)
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(port, host, () => resolve(listener))
    listener.once('error', reject)
  })
  internalUrl = new URL(`http://127.0.0.1:${server.address().port}`)
  const cleanup = setInterval(() => {
    const now = Date.now()
    for (const [id, state] of states) if (!active.has(id) && now - state.updated > 1800000) states.delete(id)
    db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now)
  }, 60000).unref()
  return { url: internalUrl.origin, db, commerce, server, async close() {
    clearInterval(cleanup)
    await new Promise((resolve) => server.close(resolve))
    db.close()
  } }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const instance = await startServer()
  console.log(`Twiggy Genie is listening on ${instance.url}`)
}
