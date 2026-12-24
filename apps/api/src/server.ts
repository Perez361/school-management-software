// Entry point: `pnpm --filter @sms/api start` (Render) or `pnpm --filter @sms/api dev`.
import { createDb } from '@sms/db'
import { loadEnv } from '@sms/db/env'
import { buildApp } from './app.js'
import { loadConfig } from './config.js'
import { startNightlyBackups } from './lib/backups.js'
import { syncPlans } from './lib/billing.js'
import { startDailyReconciliation } from './lib/fee-payments.js'
import { paystackClient } from './lib/paystack.js'
import { expoPush } from './lib/push.js'
import { ReportWorker } from './lib/report-jobs.js'
import { storageFromConfig } from './lib/storage.js'

loadEnv()
const config = loadConfig()
const db = createDb({ connectionString: config.DATABASE_URL })
const storage = storageFromConfig(config)
const push = expoPush({ accessToken: config.EXPO_ACCESS_TOKEN })
// The report worker runs in this process unless a separate one does (RUN_REPORT_WORKER=false).
let wakeWorker = () => {}
const app = await buildApp({ config, db, storage, push, onReportQueued: () => wakeWorker() })
const worker = config.RUN_REPORT_WORKER === 'true' ? new ReportWorker(db, storage, app.log, { push }).start() : null
if (!config.SMS_API_KEY) app.log.warn('SMS_API_KEY is not set: parents cannot get sign-in codes and emergency notices are not texted')
if (worker) wakeWorker = () => worker.wake()
app.log.info({ storage: storage.kind, worker: worker ? 'in this process' : 'separate' }, 'report files and worker')
if (storage.kind === 'disk' && config.NODE_ENV === 'production') {
  app.log.warn('R2 is not set up: report files are kept on this server’s disk and are lost at the next deploy')
}
// Nightly export of every table to R2 (kept 30 days). Not to a local disk:
// on Render it is wiped at every deploy, and locally it is only test data.
if (storage.kind === 'r2') startNightlyBackups(db, storage, app.log)
else app.log.warn('Nightly backups are off until R2 is set up (Neon point-in-time restore still works)')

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
  startDailyReconciliation({ db, paystack: paystackClient(config.PAYSTACK_SECRET_KEY), push, log: app.log })
}

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down')
  await worker?.stop()
  await app.close()
  await db.destroy()
  process.exit(0)
}
process.on('SIGTERM', () => void shutdown('SIGTERM'))
process.on('SIGINT', () => void shutdown('SIGINT'))

await app.listen({ port: config.PORT, host: config.HOST })
