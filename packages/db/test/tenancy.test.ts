// Proves the database itself keeps schools apart, independent of API code.
// Runs against the database in DATABASE_URL_UNPOOLED (your Neon dev branch).
// Creates two throwaway schools (code TST…) and deletes them afterwards.
// Skipped when no database is configured (e.g. CI without secrets).
import { randomBytes } from 'node:crypto'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, type Database } from '../src/index.js'
import { loadEnv } from '../src/env.js'

loadEnv()
const url = process.env.DATABASE_URL_UNPOOLED

describe.skipIf(!url)('tenant isolation (row-level security)', () => {
  let db: Database
  const tag = randomBytes(3).toString('hex').toUpperCase()
  const ids = {} as Record<'a' | 'b', { school: string; class: string; student: string; term: string; invoice: string }>

  async function makeSchool(code: string) {
    return db.withBypass(async (tx) => {
      const school = await tx.insertInto('schools').values({ code, name: `Test ${code}` })
        .returning('id').executeTakeFirstOrThrow()
      const school_id = school.id
      const year = await tx.insertInto('academic_years').values({ school_id, name: '2026/2027' })
        .returning('id').executeTakeFirstOrThrow()
      const term = await tx.insertInto('terms')
        .values({ school_id, academic_year_id: year.id, name: 'Term 1', sequence: 1, is_current: true })
        .returning('id').executeTakeFirstOrThrow()
      const cls = await tx.insertInto('classes').values({ school_id, name: 'Basic 7', level: 'JHS 1' })
        .returning('id').executeTakeFirstOrThrow()
      const student = await tx.insertInto('students')
        .values({ school_id, student_no: 'S1', name: `Student ${code}`, gender: 'female', date_of_birth: '2013-01-01', class_id: cls.id })
        .returning('id').executeTakeFirstOrThrow()
      const invoice = await tx.insertInto('student_invoices')
        .values({ school_id, student_id: student.id, term_id: term.id, invoice_no: 'INV-1' })
        .returning('id').executeTakeFirstOrThrow()
      await tx.insertInto('invoice_lines')
        .values({ school_id, invoice_id: invoice.id, description: 'Tuition', amount_minor: 100000 }).execute()
      await tx.insertInto('payments')
        .values({ school_id, student_id: student.id, invoice_id: invoice.id, amount_minor: 40000, method: 'cash' }).execute()
      return { school: school_id, class: cls.id, student: student.id, term: term.id, invoice: invoice.id }
    })
  }

  beforeAll(async () => {
    db = createDb({ connectionString: url!, max: 2 })
    ids.a = await makeSchool(`TSTA${tag}`)
    ids.b = await makeSchool(`TSTB${tag}`)
  })

  afterAll(async () => {
    if (!db) return
    await db.withBypass(async (tx) => {
      const schoolIds = [ids.a?.school, ids.b?.school].filter(Boolean) as string[]
      if (schoolIds.length === 0) return
      for (const table of ['payments', 'invoice_lines', 'student_invoices', 'students', 'classes', 'terms', 'academic_years'] as const) {
        await tx.deleteFrom(table).where('school_id', 'in', schoolIds).execute()
      }
      await tx.deleteFrom('schools').where('id', 'in', schoolIds).execute()
    })
    await db.destroy()
  })

  it('shows nothing to a school id that owns no rows', async () => {
    const rows = await db.withSchool('00000000-0000-0000-0000-000000000000', (tx) =>
      tx.selectFrom('students').select('id').where('id', 'in', [ids.a.student, ids.b.student]).execute())
    expect(rows).toEqual([])
  })

  it('runs as the restricted app role, not the owner', async () => {
    const row = await db.withSchool(ids.a.school, async (tx) =>
      (await sql<{ role: string; bypass: boolean }>`
        select current_user as role, rolbypassrls as bypass from pg_roles where rolname = current_user`.execute(tx)).rows[0])
    expect(row).toEqual({ role: 'sms_app', bypass: false })
  })

  it('shows a school only its own rows, even when asked for another school by id', async () => {
    const rows = await db.withSchool(ids.a.school, (tx) =>
      tx.selectFrom('students').select(['id', 'school_id'])
        .where('id', 'in', [ids.a.student, ids.b.student]).execute())
    expect(rows).toEqual([{ id: ids.a.student, school_id: ids.a.school }])

    const other = await db.withSchool(ids.a.school, (tx) =>
      tx.selectFrom('schools').select('id').where('id', '=', ids.b.school).execute())
    expect(other).toEqual([])
  })

  it('refuses to insert a row for another school', async () => {
    await expect(db.withSchool(ids.a.school, (tx) =>
      tx.insertInto('classes').values({ school_id: ids.b.school, name: 'Sneaky', level: 'X' }).execute(),
    )).rejects.toThrow(/row-level security/)
  })

  it('cannot update or delete another school\'s rows', async () => {
    const updated = await db.withSchool(ids.a.school, (tx) =>
      tx.updateTable('students').set({ name: 'Changed' }).where('id', '=', ids.b.student).executeTakeFirst())
    expect(updated.numUpdatedRows).toBe(0n)

    const deleted = await db.withSchool(ids.a.school, (tx) =>
      tx.deleteFrom('payments').where('student_id', '=', ids.b.student).executeTakeFirst())
    expect(deleted.numDeletedRows).toBe(0n)
  })

  it('cannot move a row to another school', async () => {
    await expect(db.withBypass((tx) =>
      tx.updateTable('students').set({ school_id: ids.b.school }).where('id', '=', ids.a.student).execute(),
    )).rejects.toThrow(/school_id cannot be changed/)
  })

  it('cannot link a row to another school\'s record, even with RLS bypassed', async () => {
    await expect(db.withBypass((tx) =>
      tx.insertInto('students').values({
        school_id: ids.a.school, student_no: 'X1', name: 'Mixed', gender: 'male',
        date_of_birth: '2013-01-01', class_id: ids.b.class,
      }).execute(),
    )).rejects.toThrow(/foreign key/)
  })

  it('bumps version and change_seq on every update', async () => {
    const before = await db.withSchool(ids.a.school, (tx) =>
      tx.selectFrom('students').select(['version', 'change_seq']).where('id', '=', ids.a.student).executeTakeFirstOrThrow())
    const after = await db.withSchool(ids.a.school, (tx) =>
      tx.updateTable('students').set({ phone: '+233240000000' }).where('id', '=', ids.a.student)
        .returning(['version', 'change_seq']).executeTakeFirstOrThrow())
    expect(after.version).toBe(before.version + 1)
    expect(after.change_seq).toBeGreaterThan(before.change_seq)
  })

  it('calculates invoice balances per school', async () => {
    const rows = await db.withSchool(ids.a.school, (tx) =>
      tx.selectFrom('invoice_balances').select(['invoice_id', 'total_minor', 'paid_minor', 'balance_minor'])
        .where('invoice_id', 'in', [ids.a.invoice, ids.b.invoice]).execute())
    expect(rows).toEqual([{ invoice_id: ids.a.invoice, total_minor: 100000, paid_minor: 40000, balance_minor: 60000 }])
  })

  it('keeps the audit log append-only', async () => {
    await expect(db.withSchool(ids.a.school, async (tx) => {
      const row = await tx.insertInto('audit_log')
        .values({ school_id: ids.a.school, action: 'test.event', entity: 'students', entity_id: ids.a.student })
        .returning('id').executeTakeFirstOrThrow()
      await sql`update audit_log set action = 'tampered' where id = ${row.id}`.execute(tx)
    // The app role has no UPDATE right on audit_log; the trigger is a second guard.
    })).rejects.toThrow(/permission denied|append-only/)
  })
})
