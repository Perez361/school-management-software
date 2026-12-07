// Nightly backups (Phase 9) and the readiness check for uptime monitors.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { gunzipSync } from 'node:zlib'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { exportDatabase, KEEP_DAYS, readManifest, removeExpiredBackup } from '../src/lib/backups.js'
import { diskStorage } from '../src/lib/storage.js'
import { hasDatabase, setUp, type TestContext } from './helpers.js'

describe.skipIf(!hasDatabase)('backups and health', () => {
  const storage = diskStorage(mkdtempSync(path.join(tmpdir(), 'sms-backups-')))
  let ctx: TestContext

  beforeAll(async () => { ctx = await setUp() })
  afterAll(async () => { await ctx?.close() })

  it('says when the API and its database are ready', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/health/ready' })
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ status: 'ok', database: 'ok' })
  })

  it('exports every table with its rows, and a manifest written last', async () => {
    const manifest = await exportDatabase(ctx.db, storage, '2031-01-15')
    const names = manifest.tables.map((t) => t.name)
    expect(names).toEqual(expect.arrayContaining(['schools', 'students', 'payments', 'users', 'notices']))

    // Row counts match the database (schools barely change while the test runs).
    const { rows } = await ctx.db.withBypass((tx) => sql<{ n: number }>`select count(*)::int as n from schools`.execute(tx))
    const schools = manifest.tables.find((t) => t.name === 'schools')!
    expect(Math.abs(schools.rows - rows[0].n)).toBeLessThanOrEqual(2)

    // Each file is gzipped JSON lines that read back.
    const file = await storage.get('backups/2031-01-15/schools.jsonl.gz')
    const lines = gunzipSync(file!).toString('utf8').trim().split('\n')
    expect(lines).toHaveLength(schools.rows)
    expect(JSON.parse(lines[0])).toHaveProperty('code')
    expect(await readManifest(storage, '2031-01-15')).toMatchObject({ day: '2031-01-15' })
  })

  it('removes the backup from 30 days ago, and only that one', async () => {
    await exportDatabase(ctx.db, storage, '2031-02-01')
    const thirtyDaysLater = new Date(Date.UTC(2031, 1, 1 + KEEP_DAYS, 3))
    expect(await removeExpiredBackup(storage, thirtyDaysLater)).toBe('2031-02-01')
    expect(await readManifest(storage, '2031-02-01')).toBeNull()
    expect(await storage.get('backups/2031-02-01/schools.jsonl.gz')).toBeNull()
    expect(await readManifest(storage, '2031-01-15')).not.toBeNull()
    expect(await removeExpiredBackup(storage, thirtyDaysLater)).toBeNull()
  })
})
