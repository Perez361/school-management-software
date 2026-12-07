// Entry point: `pnpm --filter @sms/api start` (Render) or `pnpm --filter @sms/api dev`.
import { createDb } from '@sms/db'
import { loadEnv } from '@sms/db/env'
import { buildApp } from './app.js'
import { loadConfig } from './config.js'
import { syncPlans } from './lib/billing.js'
import { startDailyReconciliation } from './lib/fee-payments.js'
import { paystackClient } from './lib/paystack.js'

loadEnv()
const config = loadConfig()
const db = createDb({ connectionString: config.DATABASE_URL })
const app = await buildApp({ config, db })

// Prices and limits come from src/plans.ts. A mistake there is logged, not
// fatal: the API keeps serving with the plans already in the database.
try {
  const offered = await syncPlans(db)
  app.log.info({ plans: offered }, offered.length ? 'plans updated' : 'no priced plans in src/plans.ts: nothing is offered for purchase')
} catch (err) {
  app.log.error({ err }, 'could not update plans from src/plans.ts')
}
if (!config.PAYSTACK_SECRET_KEY) {
  app.log.warn('PAYSTACK_SECRET_KEY is not set: schools cannot pay for their plan, and parents cannot pay fees online')
} else {
  // Compare yesterday's online fee payments with Paystack's, once a day.
  startDailyReconciliation(db, paystackClient(config.PAYSTACK_SECRET_KEY), app.log)
}

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down')
  await app.close()
  await db.destroy()
  process.exit(0)
}
process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))

await app.listen({ port: config.PORT, host: config.HOST })
