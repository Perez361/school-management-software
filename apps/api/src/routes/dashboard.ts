import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { sql } from 'kysely'
import { z } from 'zod'
import { addTotals } from '@sms/shared/fees'
import { averageOf } from '@sms/shared/gradebook'
import { leftMark } from '@sms/shared/people'
import { can } from '@sms/shared/permissions'
import { unsettledDuplicates } from '../lib/duplicates.js'
import { cedis, creditsToSortOut, mostOwing, termFeesByClass } from '../lib/fee-accounts.js'
import { resolveTermId } from '../lib/queries.js'

const count = sql<number>`count(*)::int`

export const dashboardRoutes: FastifyPluginAsyncZod = async (app) => {
  app.get('/dashboard', {
    config: { access: 'dashboard' },
    schema: { querystring: z.object({ termId: z.uuid().optional() }) },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const termId = await resolveTermId(tx, request.query.termId)
      const activeStudents = tx.selectFrom('students').where('deletedAt', 'is', null).where('status', '=', 'active')

      const [students, parents, staff, classes, gender, enrolment, feesByClass, topStudents] = await Promise.all([
        activeStudents.select(count.as('n')).executeTakeFirstOrThrow(),
        tx.selectFrom('parents').select(count.as('n')).where('deletedAt', 'is', null).executeTakeFirstOrThrow(),
        tx.selectFrom('staff').select(count.as('n')).where('deletedAt', 'is', null).executeTakeFirstOrThrow(),
        tx.selectFrom('classes').select(count.as('n')).where('deletedAt', 'is', null).executeTakeFirstOrThrow(),
        activeStudents.select([
          sql<number>`count(*) filter (where gender = 'male')::int`.as('male'),
          sql<number>`count(*) filter (where gender = 'female')::int`.as('female'),
        ]).executeTakeFirstOrThrow(),
        tx.selectFrom('classes as c')
          .leftJoin('students as s', (j) => j.onRef('s.classId', '=', 'c.id')
            .on('s.deletedAt', 'is', null).on('s.status', '=', 'active'))
          .select(['c.id as classId', 'c.name as className', sql<number>`count(s.id)::int`.as('students')])
          .where('c.deletedAt', 'is', null).groupBy(['c.id', 'c.name']).orderBy('c.name').execute(),
        termFeesByClass(tx, termId),
        tx.selectFrom('results as r')
          .innerJoin('students as s', 's.id', 'r.studentId')
          .innerJoin('classes as c', 'c.id', 'r.classId')
          .select(['r.studentId', 's.name as studentName', 'c.name as className',
            sql<number[]>`array_agg(r.total::float8)`.as('totals')])
          .where('r.termId', '=', termId).where('r.deletedAt', 'is', null).where('s.deletedAt', 'is', null)
          .groupBy(['r.studentId', 's.name', 'c.name'])
          .orderBy(sql`avg(r.total)`, 'desc').limit(5).execute(),
      ])

      return {
        termId,
        totals: { students: students.n, parents: parents.n, staff: staff.n, classes: classes.n },
        gender,
        enrolmentByClass: enrolment,
        fees: addTotals(feesByClass),
        feesByClass,
        topStudents: topStudents.map(({ totals, ...s }) => ({ ...s, average: averageOf(totals)! })),
      }
    }))

  // Things the school should look at, worked out from its data on each request.
  app.get('/notifications', { config: { access: 'dashboard' } }, async (request) =>
    request.withSchool(async (tx) => {
      const termId = await resolveTermId(tx).catch(() => null)
      type Note = { id: string; kind: string; severity: 'info' | 'warning' | 'error'; title: string; body: string; refId: string; refName: string }
      const notes: Note[] = []

      const absences = await tx.selectFrom('attendance as a').innerJoin('students as s', 's.id', 'a.studentId')
        .select(['s.id', 's.name', sql<number>`count(*)::int`.as('days'), sql<string>`max(a.date)::text`.as('last')])
        .where('a.status', '=', 'absent').where('a.deletedAt', 'is', null).where('s.deletedAt', 'is', null).where('s.status', '=', 'active')
        .where(sql<boolean>`a.date >= current_date - 7`)
        .groupBy(['s.id', 's.name']).orderBy(sql`count(*)`, 'desc').limit(25).execute()
      for (const a of absences) {
        const days = `${a.days} day${a.days === 1 ? '' : 's'}`
        notes.push({ id: `absent_${a.id}_${a.last}`, kind: 'absent', severity: a.days >= 3 ? 'error' : 'warning',
          title: `Absent ${days}`, body: `${a.name} was absent ${days} this week (last: ${a.last})`, refId: a.id, refName: a.name })
      }

      for (const o of await mostOwing(tx, termId, 25)) {
        const from = o.earlierMinor === 0 ? '' : o.earlierMinor === o.owedMinor ? ' from earlier terms' : ` (${cedis(o.earlierMinor)} of it from earlier terms)`
        notes.push({ id: `fee_${o.id}_${o.owedMinor}`, kind: 'fee_owed', severity: 'warning', title: 'Outstanding fees',
          body: `${o.name}${o.status === 'active' ? '' : ` (${leftMark(o.status)!.toLowerCase()})`} owes ${cedis(o.owedMinor)}${from}`, refId: o.id, refName: o.name })
      }

      // Fees paid online in the last three days: the school hears about them without looking.
      const paidOnline = await tx.selectFrom('payments as p').innerJoin('students as s', 's.id', 'p.studentId')
        .select(['p.id', 'p.amountMinor', 'p.receiptNo', 'p.invoiceId', 's.name'])
        .where('p.paystackReference', 'is not', null).where('p.status', '=', 'success').where('p.deletedAt', 'is', null)
        .where(sql<boolean>`p.paid_at >= now() - interval '3 days'`)
        .orderBy('p.paidAt', 'desc').limit(25).execute()
      for (const p of paidOnline) {
        notes.push({ id: `paid_online_${p.id}`, kind: 'fee_paid_online', severity: 'info', title: 'Fee paid online',
          body: `${cedis(p.amountMinor)} received for ${p.name}${p.receiptNo ? ` (receipt ${p.receiptNo})` : ''}`,
          refId: p.invoiceId ?? p.id, refName: p.name })
      }

      // Differences the last payment check with Paystack found.
      const lastCheck = await tx.selectFrom('feeReconciliations').select(['day', 'problems'])
        .where('deletedAt', 'is', null).orderBy('day', 'desc').limit(1).executeTakeFirst()
      const problems = (lastCheck?.problems ?? []) as { reference: string; detail: string }[]
      for (const p of problems.slice(0, 10)) {
        notes.push({ id: `payment_check_${lastCheck!.day}_${p.reference}`, kind: 'payment_check', severity: 'error', title: 'Online payment needs checking',
          body: `${p.reference}: ${p.detail}`, refId: p.reference, refName: p.reference })
      }

      // Perhaps the same money entered twice (settled on the Billing page).
      const duplicates = can(request.staff().role, 'billing') ? await unsettledDuplicates(tx, 25) : []
      for (const { studentName, payment, other } of duplicates) {
        notes.push({ id: `duplicate_${payment.id}`, kind: 'duplicate_payment', severity: 'warning', title: 'Possible duplicate payment',
          body: `${cedis(payment.amountMinor)} for ${studentName} was recorded twice on the same day (receipts ${other.receiptNo} and ${payment.receiptNo}). Check whether it is the same money.`,
          refId: payment.id, refName: studentName })
      }

      // Credit: money a bill didn't need, paid online after it was paid or voided, or
      // cash taken offline that the server refused. The school uses it on a bill or gives it back (the pupil's page).
      const credits = await creditsToSortOut(tx, 25)
      for (const p of credits.payments) {
        notes.push({ id: `credit_${p.paymentId}`, kind: 'credit', severity: 'warning', title: 'Credit to sort out',
          body: `${cedis(p.amountMinor)} for ${p.studentName} is not on any bill${p.receiptNo ? ` (receipt ${p.receiptNo})` : ''}. It is kept as credit until you use it on a bill or give it back.`,
          refId: p.studentId, refName: p.studentName })
      }
      for (const b of credits.bills) {
        notes.push({ id: `overpaid_${b.invoiceId}_${b.overMinor}`, kind: 'credit', severity: 'warning', title: 'Bill overpaid',
          body: `${b.studentName}’s bill ${b.invoiceNo} was paid ${cedis(b.overMinor)} more than it needed. It is kept as credit until you use it on another bill or give it back.`,
          refId: b.studentId, refName: b.studentName })
      }

      if (termId) {
        const weak = await tx.selectFrom('results as r').innerJoin('students as s', 's.id', 'r.studentId')
          .select(['s.id', 's.name', sql<number[]>`array_agg(r.total::float8)`.as('totals')])
          .where('r.termId', '=', termId).where('r.deletedAt', 'is', null).where('s.deletedAt', 'is', null).where('s.status', '=', 'active')
          .groupBy(['s.id', 's.name']).having(sql<boolean>`avg(r.total) < 50`)
          .orderBy(sql`avg(r.total)`).limit(25).execute()
        for (const { totals, ...pupil } of weak) {
          const w = { ...pupil, average: averageOf(totals)! }
          if (w.average >= 50) continue // rounded up to a pass
          notes.push({ id: `perf_${w.id}_${termId}`, kind: 'poor_performance', severity: w.average < 40 ? 'error' : 'warning',
            title: 'Low academic performance', body: `${w.name} is averaging ${w.average}% this term`, refId: w.id, refName: w.name })
        }
      }

      const idleTeachers = await tx.selectFrom('staff').select(['id', 'name'])
        .where('deletedAt', 'is', null).where('classId', 'is', null).where('jobTitle', 'ilike', '%teacher%')
        .orderBy('name').limit(10).execute()
      for (const t of idleTeachers) {
        notes.push({ id: `unassigned_staff_${t.id}`, kind: 'unassigned_staff', severity: 'info', title: 'Teacher has no class',
          body: `${t.name} is a teacher but has not been assigned a class`, refId: t.id, refName: t.name })
      }

      const emptyClasses = await tx.selectFrom('classes as c').select(['c.id', 'c.name'])
        .where('c.deletedAt', 'is', null)
        .where((eb) => eb.not(eb.exists(eb.selectFrom('students as s').select('s.id')
          .whereRef('s.classId', '=', 'c.id').where('s.deletedAt', 'is', null).where('s.status', '=', 'active'))))
        .orderBy('c.name').limit(10).execute()
      for (const c of emptyClasses) {
        notes.push({ id: `empty_class_${c.id}`, kind: 'empty_class', severity: 'info', title: 'Empty class',
          body: `${c.name} has no students enrolled`, refId: c.id, refName: c.name })
      }

      const noParent = await tx.selectFrom('students').select(['id', 'name'])
        .where('deletedAt', 'is', null).where('status', '=', 'active').where('parentId', 'is', null)
        .orderBy('name').limit(20).execute()
      for (const s of noParent) {
        notes.push({ id: `no_parent_${s.id}`, kind: 'no_parent', severity: 'info', title: 'No parent linked',
          body: `${s.name} has no parent or guardian assigned`, refId: s.id, refName: s.name })
      }

      return notes
    }))
}
