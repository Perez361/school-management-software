import { CamelCasePlugin, Kysely, PostgresDialect, sql, type Transaction } from 'kysely'
import pg from 'pg'
import type { DB } from './types.js'

export type { DB } from './types.js'
export type Tx = Transaction<DB>

// Postgres type OIDs.
const INT8 = 20
const NUMERIC = 1700
const DATE = 1082

/**
 * Value parsers. These must match the --type-mapping / --numeric-parser /
 * --date-parser options in scripts/codegen.ts, or the generated types lie.
 */
function getTypeParser(oid: number, format?: 'text' | 'binary') {
  if (oid === INT8) {
    return (value: string) => {
      const n = Number(value)
      if (!Number.isSafeInteger(n)) throw new RangeError(`bigint out of safe range: ${value}`)
      return n
    }
  }
  if (oid === NUMERIC) return (value: string) => Number(value)
  if (oid === DATE) return (value: string) => value
  return pg.types.getTypeParser(oid, format as 'text')
}

/**
 * The role every transaction runs as. The connection logs in as Neon's owner
 * role, which bypasses row-level security; sms_app does not. See migration
 * 20261206194709416_app-role.sql.
 */
const APP_ROLE = 'sms_app'

/**
 * Database access for the API and worker. There is deliberately no way to run
 * a query outside one of these two functions, so no query can skip the
 * row-level security that keeps schools apart.
 */
export interface Database {
  /**
   * Runs `fn` in a transaction locked to one school: every query inside sees
   * and writes only that school's rows, even if a WHERE clause is forgotten.
   * Use this for every normal API request.
   */
  withSchool<T>(schoolId: string, fn: (tx: Tx) => Promise<T>): Promise<T>
  /**
   * Runs `fn` with access to every school, for code not acting for one school:
   * sign-in (the school is not known yet), Paystack webhooks, background jobs,
   * the platform owner console, seeding. Keep these call sites few and obvious.
   */
  withBypass<T>(fn: (tx: Tx) => Promise<T>): Promise<T>
  /** Closes all connections. */
  destroy(): Promise<void>
}

export interface CreateDbOptions {
  connectionString: string
  /** Max pooled connections (Neon's pooler handles the fan-out). */
  max?: number
}

export function createDb({ connectionString, max = 10 }: CreateDbOptions): Database {
  const pool = new pg.Pool({
    connectionString,
    max,
    types: { getTypeParser } as pg.CustomTypesConfig,
  })
  // A connection can drop at any moment (a network fault, Neon restarting). pg
  // announces it as an 'error' event, and Node stops the whole program when
  // nobody listens. The query it was running fails by itself, and the pool
  // throws the connection away, so there is nothing to do but say so. Only the
  // message: the error can carry the connection, password included.
  pool.on('connect', (client) => {
    let lost = false // one drop can be announced twice
    client.on('error', (err) => {
      if (!lost) console.warn(`A database connection was lost: ${err.message}`)
      lost = true
    })
  })
  pool.on('error', () => {}) // the same drop again, when the connection was idle
  const kysely = new Kysely<DB>({
    dialect: new PostgresDialect({ pool }),
    // Code uses camelCase (schoolId); the database keeps snake_case (school_id).
    // Raw sql`` fragments are not converted, so write snake_case in them.
    plugins: [new CamelCasePlugin()],
  })

  // SET LOCAL lasts only until the transaction ends, so nothing leaks to the
  // next user of the pooled connection (safe with Neon's transaction pooler).
  // All settings go in one statement: one round trip instead of one each.
  function run<T>(settings: Record<string, string>, fn: (tx: Tx) => Promise<T>): Promise<T> {
    const calls = [['role', APP_ROLE], ...Object.entries(settings)]
      .map(([name, value]) => sql`set_config(${name}, ${value}, true)`)
    return kysely.transaction().execute(async (tx) => {
      await sql`select ${sql.join(calls)}`.execute(tx)
      return fn(tx)
    })
  }

  return {
    withSchool: (schoolId, fn) => run({ 'app.school_id': schoolId }, fn),
    withBypass: (fn) => run({ 'app.bypass_rls': 'on' }, fn),
    destroy: () => kysely.destroy(),
  }
}

