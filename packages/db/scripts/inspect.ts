// Quick look at the database: tables with row-level security state, applied
// migrations, and the schools present.
import pg from 'pg'
import { loadEnv } from '../src/env.js'

loadEnv()
const client = new pg.Client({ connectionString: process.env.DATABASE_URL_UNPOOLED })
await client.connect()
const { rows } = await client.query(`
  select c.relname as table, c.relrowsecurity as rls, c.relforcerowsecurity as forced,
         (select count(*) from pg_policy p where p.polrelid = c.oid) as policies
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' order by 1`)
console.table(rows)
const m = await client.query('select name from pgmigrations order by id')
console.log('migrations:', m.rows.map((r) => r.name).join(', '))
const s = await client.query('select code, name from schools order by code')
console.log('schools:', s.rows.map((r) => `${r.code} (${r.name})`).join(', ') || 'none')
await client.end()
