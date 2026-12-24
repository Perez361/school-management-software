import cors from '@fastify/cors'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import type { Database } from '@sms/db'
import Fastify, { type FastifyServerOptions } from 'fastify'
import { sql } from 'kysely'
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod'
import type { Config } from './config.js'
import { SchoolAccess } from './lib/billing.js'
import { errorHandler } from './lib/errors.js'
import { paystackClient, type Paystack } from './lib/paystack.js'
import { expoPush, type Push } from './lib/push.js'
import { arkeselSms, logSms, type Sms } from './lib/sms.js'
import { storageFromConfig, type FileStorage } from './lib/storage.js'
import { TokenService } from './lib/tokens.js'
import { contextPlugin } from './plugins/context.js'
import { routes } from './routes/index.js'

export interface BuildOptions {
  config: Config
  db: Database
  /** Requests allowed per minute per IP on sign-in routes. Lower in tests that check it. */
  authRateLimit?: number
  logger?: FastifyServerOptions['logger']
  /** Paystack client; by default a real one when PAYSTACK_SECRET_KEY is set. Tests pass a fake. */
  paystack?: Paystack | null
  /** How long a school's subscription state is cached, in ms (tests use 0). */
  accessCacheMs?: number
  /** Where generated files go; by default R2 or STORAGE_DIR from the config. */
  storage?: FileStorage
  /** Called when a report job is queued (the in-process worker starts on it). */
  onReportQueued?: () => void
  /** Push notifications to the parents' app; by default Expo's push service. Tests pass a fake. */
  push?: Push
  /** Text messages; by default Arkesel when SMS_API_KEY is set, else logged (not in production). Tests pass a fake. */
  sms?: Sms | null
  /** Hears of every route as it is added (tests check that each one's answer is described). */
  onRoute?: (method: string, path: string) => void
}

export async function buildApp({ config, db, authRateLimit = 10, logger, paystack, accessCacheMs, storage, onReportQueued, push, sms, onRoute }: BuildOptions) {
  const app = Fastify({
    logger: logger ?? {
      level: config.LOG_LEVEL,
      // Never log credentials or tokens.
      redact: ['req.headers.authorization', 'req.headers["x-paystack-signature"]', 'req.body.password', 'req.body.refreshToken', 'req.body.code'],
      ...(config.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty' } } : {}),
    },
    // Render sits behind a proxy; trust it for the client IP (rate limiting).
    trustProxy: config.NODE_ENV === 'production',
    bodyLimit: 1024 * 1024,
  }).withTypeProvider<ZodTypeProvider>()

  app.setValidatorCompiler(validatorCompiler)
  app.setSerializerCompiler(serializerCompiler)
  app.setErrorHandler(errorHandler)
  app.setNotFoundHandler((request, reply) =>
    reply.status(404).send({ error: { code: 'not_found', message: `No route ${request.method} ${request.url}` } }))

  if (onRoute) app.addHook('onRoute', ({ method, url }) => [method].flat().forEach((m) => onRoute(m, url)))

  await app.register(helmet)
  await app.register(cors, {
    origin: config.corsOrigins,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type'],
    // So the desktop can read a download's file name, and the server's clock (to correct its own).
    exposedHeaders: ['Content-Disposition', 'Date'],
  })
  // Off by default; sign-in routes opt in with config.rateLimit.
  await app.register(rateLimit, { global: false })

  const tokens = new TokenService(config.JWT_ACCESS_SECRET, config.accessTokenTtlSeconds)
  const schoolAccess = new SchoolAccess(db, accessCacheMs)
  const payments = paystack !== undefined
    ? paystack
    : config.PAYSTACK_SECRET_KEY ? paystackClient(config.PAYSTACK_SECRET_KEY) : null
  const texts = sms !== undefined
    ? sms
    : config.SMS_API_KEY && config.SMS_SENDER_ID
      ? arkeselSms({ apiKey: config.SMS_API_KEY, senderId: config.SMS_SENDER_ID, sandbox: config.SMS_SANDBOX === 'true' })
      : config.NODE_ENV === 'production' ? null : logSms(app.log)
  await app.register(contextPlugin, { db, tokens, schoolAccess })
  await app.register(routes, {
    prefix: '/v1', db, tokens, config, authRateLimit, schoolAccess, paystack: payments,
    storage: storage ?? storageFromConfig(config), onReportQueued: onReportQueued ?? (() => {}),
    push: push ?? expoPush({ accessToken: config.EXPO_ACCESS_TOKEN }), sms: texts,
  })

  app.get('/health', { config: { access: 'public' } }, async () => ({ status: 'ok' }))
  // For uptime monitors: also proves the database answers (503 if not).
  app.get('/health/ready', { config: { access: 'public' } }, async (_request, reply) => {
    try {
      await db.withBypass((tx) => sql`select 1`.execute(tx))
      return { status: 'ok', database: 'ok' }
    } catch {
      return reply.status(503).send({ status: 'unavailable', database: 'unreachable' })
    }
  })

  return app
}

export type App = Awaited<ReturnType<typeof buildApp>>
