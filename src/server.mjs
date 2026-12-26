import express from 'express'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { cities, dishes, restaurants } from './catalog.mjs'
import { makeCommerce } from './commerce.mjs'
import { connectMcp, handleMcp } from './mcp.mjs'
import { runTurn } from './genie.mjs'
import { credentials, definitions, profile, profileChanges } from './schemas.mjs'
import {
  AppError, authenticate, createEvalUser, deleteAccount, digest, login, openStore, reserveModelCall, signup, sweepExpiredAccounts,
} from './store.mjs'

const signupForm = credentials.extend({ profile: profile.extend({ address: z.string().trim().min(4).max(300) }) })
const deleteForm = credentials.pick({ password: true })
const chatForm = z.object({ message: z.string().trim().min(1).max(2000) })
const setSse = (res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' })
  res.flushHeaders()
  return (name, payload) => {
    if (!res.destroyed) res.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`)
  }
}

function limitRequests(max, now, keyFor = (req) => req.ip) {
  const requests = new Map()
  return (req, _res, next) => {
    const time = now()
    const key = keyFor(req)
    if (requests.size >= 3000) {
      for (const [id, value] of requests) if (value.expires <= time) requests.delete(id)
      if (requests.size >= 3000 && !requests.has(key)) {
        return next(new AppError('RATE_LIMITED', 'Twiggy is busy. Please try again in a minute.', 429, 60))
      }
    }
    const current = requests.get(key)
    const entry = current?.expires > time ? current : { count: 0, expires: time + 60000 }
    requests.set(key, entry)
    if (entry.count >= max) {
      const retryAfter = Math.ceil((entry.expires - time) / 1000)
      return next(new AppError('RATE_LIMITED', 'Too many requests. Please wait a moment and try again.', 429, retryAfter))
    }
    entry.count++
    next()
  }
}

export async function startServer(options = {}) {
  const now = options.now ?? Date.now
  const proxyHops = Number(options.trustProxy ?? process.env.TRUST_PROXY ?? 0)
  if (!Number.isSafeInteger(proxyHops) || proxyHops < 0) throw new Error('TRUST_PROXY must be a nonnegative integer.')
  const llmDailyLimit = Number(options.llmDailyLimit ?? process.env.LLM_DAILY_LIMIT ?? 100)
  if (!Number.isSafeInteger(llmDailyLimit) || llmDailyLimit < 0) throw new Error('LLM_DAILY_LIMIT must be a nonnegative integer.')
  const publicHttps = options.publicHttps ?? process.env.PUBLIC_HTTPS === 'true'
  const db = await openStore(options.dbPath, now())
  sweepExpiredAccounts(db, now())
  const commerce = makeCommerce(db, options.commerce)
  const app = express()
  const states = new Map()
  const active = new Set()
  const orderStreams = new Map()
  const allowEval = options.allowEval ?? process.env.ENABLE_EVAL_TOKENS !== 'false'
  const planner = {
    ...(options.planner ?? {
      key: process.env.LLM_API_KEY, url: process.env.LLM_BASE_URL ?? 'https://api.openai.com/v1',
      model: process.env.LLM_MODEL ?? 'gpt-4.1-mini',
      inputRate: process.env.LLM_INPUT_USD_PER_MILLION === undefined ? undefined : Number(process.env.LLM_INPUT_USD_PER_MILLION),
      outputRate: process.env.LLM_OUTPUT_USD_PER_MILLION === undefined ? undefined : Number(process.env.LLM_OUTPUT_USD_PER_MILLION),
    }),
    reserveCall: () => reserveModelCall(db, llmDailyLimit, now()),
  }
  const allowedOrigins = new Set(options.publicOrigins ?? (process.env.PUBLIC_ORIGINS ?? '').split(',').map((value) => value.trim()).filter(Boolean))
  const userKey = (req) => req.userId
  const authLimit = limitRequests(20, now)
  const evalLimit = limitRequests(150, now)
  const chatLimit = limitRequests(30, now, userKey)
  const mcpLimit = limitRequests(300, now, userKey)
  const commerceLimit = limitRequests(300, now, userKey)
  let internalUrl

  app.disable('x-powered-by')
  app.set('trust proxy', proxyHops || false)
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Permissions-Policy': 'geolocation=(self), microphone=(), camera=()',
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    })
    if (req.secure || publicHttps) res.set('Strict-Transport-Security', 'max-age=31536000')
    if (req.path.startsWith('/api') || req.path === '/mcp') res.set('Cache-Control', 'no-store')
    next()
  })
  app.use(express.json({ limit: '32kb' }))
  function auth(req, res, next) {
    req.bearer = req.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1]
    req.userId = authenticate(db, req.bearer, now())
    next()
  }

  function closeTracking(userId, bearer) {
    for (const stream of orderStreams.get(userId) ?? []) {
      if (!bearer || stream.bearer === bearer) stream.close()
    }
  }

  function resetChat(userId) {
    commerce.clearChat(userId)
    states.delete(userId)
  }

  app.get('/api/health', (req, res) => res.json({ status: 'ok', restaurants: restaurants.length, dishes: dishes.length }))
  app.get('/api/cities', (req, res) => res.json({ cities: Object.keys(cities) }))
  app.post('/api/auth/signup', authLimit, async (req, res) => res.status(201).json(await signup(db, signupForm.parse(req.body), now)))
  app.post('/api/auth/login', authLimit, async (req, res) => res.json(await login(db, credentials.parse(req.body), now)))
  app.post('/api/auth/logout', auth, (req, res) => {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(digest(req.bearer))
    closeTracking(req.userId, req.bearer)
    resetChat(req.userId)
    res.status(204).end()
  })
  app.post('/api/auth/logout-all', auth, (req, res) => {
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(req.userId)
    closeTracking(req.userId)
    resetChat(req.userId)
    res.status(204).end()
  })
  app.delete('/api/auth/account', auth, async (req, res) => {
    const { password } = deleteForm.parse(req.body)
    await deleteAccount(db, req.userId, req.bearer, password, now)
    closeTracking(req.userId)
    states.delete(req.userId)
    res.status(204).end()
  })
  if (allowEval) app.post('/api/eval/token', evalLimit, (req, res) => res.json(createEvalUser(db, profile.parse(req.body), now())))
  app.get('/api/profile', auth, (req, res) => res.json(commerce.profile(req.userId)))
  app.put('/api/profile', auth, (req, res) => {
    if (active.has(req.userId)) throw new AppError('CHAT_BUSY', 'Wait for Genie to finish before editing your delivery details.', 409)
    const result = commerce.updateProfile(req.userId, profileChanges.parse(req.body))
    states.delete(req.userId)
    res.json(result)
  })

  for (const [tool, definition] of Object.entries(definitions)) {
    app.post(`/api/commerce/${tool}`, auth, commerceLimit, (req, res) => {
      res.json(definition.output.parse(commerce[tool](req.userId, definition.input.parse(req.body ?? {}))))
    })
  }
  app.all('/mcp', (req, res, next) => {
    const origin = req.get('origin')
    res.vary('Origin')
    if (origin) {
      if (!allowedOrigins.has(origin) && origin !== internalUrl?.origin) {
        throw new AppError('BAD_ORIGIN', 'This request origin is not allowed.', 403)
      }
      res.set({
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, MCP-Protocol-Version, MCP-Session-Id, Last-Event-ID',
        'Access-Control-Expose-Headers': 'MCP-Session-Id, Retry-After',
      })
      if (req.method === 'OPTIONS') return res.status(204).end()
    }
    next()
  }, auth, mcpLimit, (req, res) => handleMcp(req, res, commerce))

  app.post('/api/chat', auth, chatLimit, async (req, res) => {
    const { message } = chatForm.parse(req.body)
    const { userId, bearer } = req
    if (active.has(userId)) throw new AppError('CHAT_BUSY', 'Wait for Genie to finish the previous message.', 409)
    active.add(userId)
    const emit = setSse(res)
    let client
    try {
      client = await connectMcp(new URL('/mcp', internalUrl), bearer)
      const state = states.get(userId) ?? {}
      state.updated = now()
      states.set(userId, state)
      const turn = await runTurn({ message, user: commerce.profile(userId), state, client, emit, planner,
        allergy: commerce.cartAllergy(userId),
        rememberAllergy: (rules, pending) => commerce.rememberCartAllergy(userId, rules, pending) })
      for (const segment of turn.text.match(/\S+\s*/g) ?? []) emit('delta', { text: segment })
      emit('done', { outcome: turn.outcome, usage: turn.usage })
    } catch {
      console.error('Chat failed.')
      emit('error', { message: 'Genie couldn’t finish this turn. Please try again.' })
    } finally {
      active.delete(userId)
      if (client) await client.close().catch(() => {})
      res.end()
    }
  })

  app.delete('/api/chat', auth, chatLimit, (req, res) => {
    if (active.has(req.userId)) throw new AppError('CHAT_BUSY', 'Wait for Genie to finish the previous message.', 409)
    resetChat(req.userId)
    res.status(204).end()
  })

  app.get('/api/orders/:orderId/events', auth, (req, res) => {
    const { userId, bearer } = req
    const input = definitions.track_order.input.parse({ order_id: req.params.orderId })
    const initial = commerce.track_order(userId, input)
    const streams = orderStreams.get(userId) ?? new Set()
    if (streams.size >= 3) {
      throw new AppError('TRACKING_LIMIT', 'Close another tracking view before opening this one.', 429, 1)
    }
    const emit = setSse(res)
    let interval
    let previous
    const release = () => {
      clearInterval(interval)
      if (streams.delete(stream) && !streams.size) orderStreams.delete(userId)
    }
    const stream = {
      bearer,
      close() {
        release()
        res.end()
      },
    }
    function push(order) {
      if (order.status !== previous) emit('order', order)
      previous = order.status
      if (['CANCELLED', 'DELIVERED'].includes(order.status)) stream.close()
    }
    streams.add(stream)
    orderStreams.set(userId, streams)
    res.once('close', release)
    push(initial)
    if (res.writableEnded) return
    interval = setInterval(() => {
      try {
        authenticate(db, bearer, now())
        push(commerce.track_order(userId, input))
      } catch (error) {
        if (!(error instanceof AppError && error.code === 'UNAUTHORIZED')) console.error('Order tracking stopped.')
        stream.close()
      }
    }, 1200)
  })

  app.use(express.static(fileURLToPath(new URL('../public/', import.meta.url))))
  app.use((req, res) => res.status(404).json({ code: 'NOT_FOUND', message: 'This route does not exist.' }))
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return res.end()
    if (error instanceof AppError) {
      if (error.retryAfter !== undefined) res.set('Retry-After', String(error.retryAfter))
      return res.status(error.status).json({ code: error.code, message: error.message })
    }
    if (error instanceof z.ZodError) {
      return res.status(400).json({ code: 'INVALID_INPUT', message: error.issues.map((issue) =>
        `${issue.path.join('.') || 'request'} ${issue.message}`).join('. ') })
    }
    if (error.status === 400 || error.status === 413) {
      return res.status(error.status).json({ code: 'INVALID_BODY', message: 'Expected a valid JSON request within the size limit.' })
    }
    console.error('Request failed.')
    return res.status(500).json({ code: 'SERVER_ERROR', message: 'Twiggy encountered a server error.' })
  })

  const host = options.host ?? process.env.HOST ?? process.env.IP ?? '127.0.0.1'
  const port = options.port ?? Number(process.env.PORT ?? 3000)
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(port, host, () => resolve(listener))
    listener.once('error', reject)
  })
  const { address, family, port: boundPort } = server.address()
  const internalHost = family === 'IPv6' ? `[${address === '::' ? '::1' : address}]` :
    address === '0.0.0.0' ? '127.0.0.1' : address
  internalUrl = new URL(`http://${internalHost}:${boundPort}`)
  const cleanup = setInterval(() => {
    const time = now()
    for (const [id, state] of states) if (!active.has(id) && time - state.updated > 1800000) states.delete(id)
    try {
      sweepExpiredAccounts(db, time)
    } catch {
      console.error('Account cleanup failed.')
    }
  }, 60000).unref()
  return { url: internalUrl.origin, db, commerce, server, async close() {
    clearInterval(cleanup)
    for (const userId of orderStreams.keys()) closeTracking(userId)
    await new Promise((resolve) => server.close(resolve))
    db.close()
  } }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const instance = await startServer()
  console.log(`Twiggy Genie is listening on ${instance.url}`)
}
