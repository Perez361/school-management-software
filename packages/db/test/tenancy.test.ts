// Proves the database itself keeps schools apart, independent of API code.
// Runs against the database in DATABASE_URL_UNPOOLED (your Neon dev branch).
// Creates two throwaway schools (code TST…) and purges them afterwards.
// Skipped when no database is configured (e.g. CI without secrets).
import { randomBytes } from 'node:crypto'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, type Database } from '../src/index.js'
import { loadEnv } from '../src/env.js'
import { purgeSchool } from '../src/admin.js'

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
      const schoolId = school.id
      const year = await tx.insertInto('academicYears').values({ schoolId, name: '2026/2027' })
        .returning('id').executeTakeFirstOrThrow()
      const term = await tx.insertInto('terms')
        .values({ schoolId, academicYearId: year.id, name: 'Term 1', sequence: 1, isCurrent: true })
        .returning('id').executeTakeFirstOrThrow()
      const cls = await tx.insertInto('classes').values({ schoolId, name: 'Basic 7', level: 'JHS 1' })
        .returning('id').executeTakeFirstOrThrow()
      const student = await tx.insertInto('students')
        .values({ schoolId, studentNo: 'S1', name: `Student ${code}`, gender: 'female', dateOfBirth: '2013-01-01', classId: cls.id })
        .returning('id').executeTakeFirstOrThrow()
      const invoice = await tx.insertInto('studentInvoices')
        .values({ schoolId, studentId: student.id, termId: term.id, invoiceNo: 'INV-1' })
        .returning('id').executeTakeFirstOrThrow()
      await tx.insertInto('invoiceLines')
        .values({ schoolId, invoiceId: invoice.id, description: 'Tuition', amountMinor: 100000 }).execute()
      await tx.insertInto('payments')
        .values({ schoolId, studentId: student.id, invoiceId: invoice.id, amountMinor: 40000, method: 'cash' }).execute()
      return { school: schoolId, class: cls.id, student: student.id, term: term.id, invoice: invoice.id }
    })
  }

  beforeAll(async () => {
    db = createDb({ connectionString: url!, max: 2 })
    ids.a = await makeSchool(`TSTA${tag}`)
    ids.b = await makeSchool(`TSTB${tag}`)
  })

  afterAll(async () => {
    if (!db) return
    for (const id of [ids.a?.school, ids.b?.school]) if (id) await purgeSchool(url!, id)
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
      tx.selectFrom('students').select(['id', 'schoolId'])
        .where('id', 'in', [ids.a.student, ids.b.student]).execute())
    expect(rows).toEqual([{ id: ids.a.student, schoolId: ids.a.school }])

    const other = await db.withSchool(ids.a.school, (tx) =>
      tx.selectFrom('schools').select('id').where('id', '=', ids.b.school).execute())
    expect(other).toEqual([])
  })

  it('refuses to insert a row for another school', async () => {
    await expect(db.withSchool(ids.a.school, (tx) =>
      tx.insertInto('classes').values({ schoolId: ids.b.school, name: 'Sneaky', level: 'X' }).execute(),
    )).rejects.toThrow(/row-level security/)
  })

  it('cannot update or delete another school\'s rows', async () => {
    const updated = await db.withSchool(ids.a.school, (tx) =>
      tx.updateTable('students').set({ name: 'Changed' }).where('id', '=', ids.b.student).executeTakeFirst())
    expect(updated.numUpdatedRows).toBe(0n)

    const deleted = await db.withSchool(ids.a.school, (tx) =>
      tx.deleteFrom('payments').where('studentId', '=', ids.b.student).executeTakeFirst())
    expect(deleted.numDeletedRows).toBe(0n)
  })

  it('cannot move a row to another school', async () => {
    await expect(db.withBypass((tx) =>
      tx.updateTable('students').set({ schoolId: ids.b.school }).where('id', '=', ids.a.student).execute(),
    )).rejects.toThrow(/school_id cannot be changed/)
  })

  it('cannot link a row to another school\'s record, even with RLS bypassed', async () => {
    await expect(db.withBypass((tx) =>
      tx.insertInto('students').values({
        schoolId: ids.a.school, studentNo: 'X1', name: 'Mixed', gender: 'male',
        dateOfBirth: '2013-01-01', classId: ids.b.class,
      }).execute(),
    )).rejects.toThrow(/foreign key/)
  })

  it('bumps version and changeSeq on every update', async () => {
    const before = await db.withSchool(ids.a.school, (tx) =>
      tx.selectFrom('students').select(['version', 'changeSeq']).where('id', '=', ids.a.student).executeTakeFirstOrThrow())
    const after = await db.withSchool(ids.a.school, (tx) =>
      tx.updateTable('students').set({ phone: '+233240000000' }).where('id', '=', ids.a.student)
        .returning(['version', 'changeSeq']).executeTakeFirstOrThrow())
    expect(after.version).toBe(before.version + 1)
    expect(after.changeSeq).toBeGreaterThan(before.changeSeq)
  })

  it('calculates invoice balances per school', async () => {
    const rows = await db.withSchool(ids.a.school, (tx) =>
      tx.selectFrom('invoiceBalances').select(['invoiceId', 'totalMinor', 'paidMinor', 'balanceMinor'])
        .where('invoiceId', 'in', [ids.a.invoice, ids.b.invoice]).execute())
    expect(rows).toEqual([{ invoiceId: ids.a.invoice, totalMinor: 100000, paidMinor: 40000, balanceMinor: 60000 }])
  })

  it('keeps the audit log append-only', async () => {
    await expect(db.withSchool(ids.a.school, async (tx) => {
      const row = await tx.insertInto('auditLog')
        .values({ schoolId: ids.a.school, action: 'test.event', entity: 'students', entityId: ids.a.student })
        .returning('id').executeTakeFirstOrThrow()
      await sql`update audit_log set action = 'tampered' where id = ${row.id}`.execute(tx)
    // The app role has no UPDATE right on audit_log; the trigger is a second guard.
    })).rejects.toThrow(/permission denied|append-only/)
  })
})
