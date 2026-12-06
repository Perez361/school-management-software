// Connectivity check: prints server version and database name, never credentials.
import pg from 'pg'
import { loadEnv } from '../src/env.js'

loadEnv()
for (const key of ['DATABASE_URL', 'DATABASE_URL_UNPOOLED'] as const) {
  const client = new pg.Client({ connectionString: process.env[key] })
  await client.connect()
  const { rows } = await client.query(
    'select current_database() as db, version() as v',
  )
  console.log(key, 'ok:', rows[0].db, '|', String(rows[0].v).split(' on ')[0])
  await client.end()
}
