// Nightly backups (Phase 9): every table exported as gzipped JSON lines to
// file storage (Cloudflare R2), one folder per day, kept KEEP_DAYS days.
//
// Neon's point-in-time restore is the first way back after a mistake (it can
// rewind the database to a moment within its history window). These exports
// are the second: they survive losing the Neon project, and they are a copy
// of the data you can take anywhere.
//
//   backups/2026-12-08/manifest.json        what was exported, row counts
//   backups/2026-12-08/<table>.jsonl.gz     one JSON object per row
import { gzipSync } from 'node:zlib'
import type { Database } from '@sms/db'
import { sql } from 'kysely'
import type { FileStorage } from './storage.js'

export const KEEP_DAYS = 30
const PAGE = 5_000

export interface BackupManifest {
  day: string
  startedAt: string
  finishedAt: string
  tables: { name: string; rows: number; bytes: number }[]
}

const manifestKey = (day: string) => `backups/${day}/manifest.json`
const today = () => new Date().toISOString().slice(0, 10)

/** Exports every table in the public schema. Reads with RLS bypassed (it is the whole database). */
export async function exportDatabase(db: Database, storage: FileStorage, day = today()): Promise<BackupManifest> {
  const startedAt = new Date().toISOString()
  const tables = await db.withBypass(async (tx) => (await sql<{ name: string }>`
    select table_name as name from information_schema.tables
    where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`.execute(tx)).rows.map((r) => r.name))

  const out: BackupManifest['tables'] = []
  for (const name of tables) {
    const lines: string[] = []
    // Page by ctid order so a large table never sits in memory as one query result.
    for (let offset = 0; ; offset += PAGE) {
      const { rows } = await db.withBypass((tx) =>
        sql<Record<string, unknown>>`select * from ${sql.table(name)} order by ctid limit ${PAGE} offset ${offset}`.execute(tx))
      for (const row of rows) lines.push(JSON.stringify(row))
      if (rows.length < PAGE) break
    }
    const body = gzipSync(Buffer.from(lines.length ? `${lines.join('\n')}\n` : '', 'utf8'))
    await storage.put(`backups/${day}/${name}.jsonl.gz`, body, 'application/gzip')
    out.push({ name, rows: lines.length, bytes: body.byteLength })
  }

  const manifest: BackupManifest = { day, startedAt, finishedAt: new Date().toISOString(), tables: out }
  // The manifest goes last: a day without one is an unfinished backup.
  await storage.put(manifestKey(day), Buffer.from(JSON.stringify(manifest, null, 2)), 'application/json')
  return manifest
}

export async function readManifest(storage: FileStorage, day: string): Promise<BackupManifest | null> {
  const bytes = await storage.get(manifestKey(day))
  return bytes ? (JSON.parse(Buffer.from(bytes).toString('utf8')) as BackupManifest) : null
}

/** Removes the backup from KEEP_DAYS days ago (each day removes one day). */
export async function removeExpiredBackup(storage: FileStorage, now = new Date()): Promise<string | null> {
  const day = new Date(now.getTime() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10)
  const manifest = await readManifest(storage, day)
  if (!manifest) return null
  for (const t of manifest.tables) await storage.remove(`backups/${day}/${t.name}.jsonl.gz`)
  await storage.remove(manifestKey(day))
  return day
}

/**
 * Makes today's backup once a day while the API is up (checked hourly; the
 * free Render plan sleeps, so it runs on the first wake of the day).
 */
export function startNightlyBackups(db: Database, storage: FileStorage, log: { info: (o: object, m: string) => void; error: (o: object, m: string) => void }) {
  let doneDay: string | null = null
  const tick = async () => {
    const day = today()
    if (day === doneDay) return
    if (await readManifest(storage, day)) { doneDay = day; return }
    const manifest = await exportDatabase(db, storage, day)
    doneDay = day
    const removed = await removeExpiredBackup(storage)
    log.info({ day, tables: manifest.tables.length, rows: manifest.tables.reduce((n, t) => n + t.rows, 0), removed }, 'nightly backup done')
  }
  const run = () => { tick().catch((err) => log.error({ err }, 'nightly backup failed')) }
  const first = setTimeout(run, 5 * 60_000)
  const timer = setInterval(run, 60 * 60_000)
  first.unref(); timer.unref()
  return () => { clearTimeout(first); clearInterval(timer) }
}
