// Owner-level operations. These connect with the owner login directly (which
// bypasses row-level security), so they are kept out of the normal client.
// Use only from scripts, tests and the platform owner's tooling, never from a
// request handler.
import pg from 'pg'

/**
 * Deletes a school and everything it owns, including its audit log
 * (SQL function app.purge_school). Irreversible.
 */
export async function purgeSchool(connectionString: string, schoolId: string): Promise<void> {
  const client = new pg.Client({ connectionString })
  await client.connect()
  try {
    await client.query('select app.purge_school($1)', [schoolId])
  } finally {
    await client.end()
  }
}
