// The report worker on its own: `pnpm --filter @sms/api worker`.
//
// Not needed yet: the API runs the worker in its own process. Use this when
// reports outgrow that (a Render background worker on a paid plan), and set
// RUN_REPORT_WORKER=false on the API so only this one takes jobs.
import { createDb } from '@sms/db'
import { loadEnv } from '@sms/db/env'
import { loadConfig } from './config.js'
import { expoPush } from './lib/push.js'
import { ReportWorker } from './lib/report-jobs.js'
import { storageFromConfig } from './lib/storage.js'

loadEnv()
const config = loadConfig()
const line = (level: string) => (o: object, msg: string) =>
  console.log(JSON.stringify({ level, time: new Date().toISOString(), msg, ...o, ...('err' in o ? { err: String((o as { err: unknown }).err) } : {}) }))
const log = { info: line('info'), error: line('error') }
const db = createDb({ connectionString: config.DATABASE_URL, max: 4 })
const storage = storageFromConfig(config)
// A separate worker can't be woken by requests, so it checks more often.
const worker = new ReportWorker(db, storage, log, { concurrency: 3, idleMs: 10_000, push: expoPush({ accessToken: config.EXPO_ACCESS_TOKEN }) }).start()
log.info({ storage: storage.kind }, 'report worker started')

const shutdown = async () => {
  await worker.stop()
  await db.destroy()
  process.exit(0)
}
process.on('SIGTERM', () => void shutdown())
process.on('SIGINT', () => void shutdown())
