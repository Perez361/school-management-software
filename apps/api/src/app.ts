import cors from '@fastify/cors'
import helmet from '@fastify/helmet'
import rateLimit from '@fastify/rate-limit'
import type { Database } from '@sms/db'
import Fastify, { type FastifyServerOptions } from 'fastify'
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod'
import type { Config } from './config.js'
import { errorHandler } from './lib/errors.js'
import { TokenService } from './lib/tokens.js'
import { contextPlugin } from './plugins/context.js'
import { routes } from './routes/index.js'

export interface BuildOptions {
  config: Config
  db: Database
  /** Requests allowed per minute per IP on sign-in routes. Lower in tests that check it. */
  authRateLimit?: number
  logger?: FastifyServerOptions['logger']
}

export async function buildApp({ config, db, authRateLimit = 10, logger }: BuildOptions) {
  const app = Fastify({
    logger: logger ?? {
      level: config.LOG_LEVEL,
      // Never log credentials or tokens.
      redact: ['req.headers.authorization', 'req.body.password', 'req.body.refreshToken'],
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

  await app.register(helmet)
  await app.register(cors, {
    origin: config.corsOrigins,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    allowedHeaders: ['Authorization', 'Content-Type'],
  })
  // Off by default; sign-in routes opt in with config.rateLimit.
  await app.register(rateLimit, { global: false })

  const tokens = new TokenService(config.JWT_ACCESS_SECRET, config.accessTokenTtlSeconds)
  await app.register(contextPlugin, { db, tokens })
  await app.register(routes, { prefix: '/v1', db, tokens, config, authRateLimit })

  app.get('/health', { config: { access: 'public' } }, async () => ({ status: 'ok' }))

  return app
}

export type App = Awaited<ReturnType<typeof buildApp>>
