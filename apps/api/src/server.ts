// Entry point: `pnpm --filter @sms/api start` (Render) or `pnpm --filter @sms/api dev`.
import { createDb } from '@sms/db'
import { loadEnv } from '@sms/db/env'
import { buildApp } from './app.js'
import { loadConfig } from './config.js'

loadEnv()
const config = loadConfig()
const db = createDb({ connectionString: config.DATABASE_URL })
const app = await buildApp({ config, db })

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down')
  await app.close()
  await db.destroy()
  process.exit(0)
}
process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))

await app.listen({ port: config.PORT, host: config.HOST })
