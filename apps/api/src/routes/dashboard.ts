import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { sql } from 'kysely'
import { z } from 'zod'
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

      const [students, parents, staff, classes, gender, enrolment, fees, feesByClass, topStudents] = await Promise.all([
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
        tx.selectFrom('invoiceBalances').select([
          sql<number>`coalesce(sum(paid_minor), 0)::int8`.as('collectedMinor'),
          sql<number>`coalesce(sum(greatest(balance_minor, 0)), 0)::int8`.as('outstandingMinor'),
        ]).where('termId', '=', termId).executeTakeFirstOrThrow(),
        tx.selectFrom('invoiceBalances as b')
          .innerJoin('students as s', 's.id', 'b.studentId')
          .innerJoin('classes as c', 'c.id', 's.classId')
          .select(['c.id as classId', 'c.name as className',
            sql<number>`coalesce(sum(b.paid_minor), 0)::int8`.as('collectedMinor'),
            sql<number>`coalesce(sum(greatest(b.balance_minor, 0)), 0)::int8`.as('outstandingMinor')])
          .where('b.termId', '=', termId).groupBy(['c.id', 'c.name']).orderBy('c.name').execute(),
        tx.selectFrom('results as r')
          .innerJoin('students as s', 's.id', 'r.studentId')
          .innerJoin('classes as c', 'c.id', 'r.classId')
          .select(['r.studentId', 's.name as studentName', 'c.name as className',
            sql<number>`round(avg(r.total), 2)::float8`.as('average')])
          .where('r.termId', '=', termId).where('r.deletedAt', 'is', null).where('s.deletedAt', 'is', null)
          .groupBy(['r.studentId', 's.name', 'c.name'])
          .orderBy(sql`avg(r.total)`, 'desc').limit(5).execute(),
      ])

      return {
        termId,
        totals: { students: students.n, parents: parents.n, staff: staff.n, classes: classes.n },
        gender,
        enrolmentByClass: enrolment,
        fees,
        feesByClass,
        topStudents,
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
        .where('a.status', '=', 'absent').where('a.deletedAt', 'is', null).where('s.deletedAt', 'is', null)
        .where(sql<boolean>`a.date >= current_date - 7`)
        .groupBy(['s.id', 's.name']).orderBy(sql`count(*)`, 'desc').limit(25).execute()
      for (const a of absences) {
        const days = `${a.days} day${a.days === 1 ? '' : 's'}`
        notes.push({ id: `absent_${a.id}_${a.last}`, kind: 'absent', severity: a.days >= 3 ? 'error' : 'warning',
          title: `Absent ${days}`, body: `${a.name} was absent ${days} this week (last: ${a.last})`, refId: a.id, refName: a.name })
      }

      if (termId) {
        const owing = await tx.selectFrom('invoiceBalances as b').innerJoin('students as s', 's.id', 'b.studentId')
          .select(['s.id', 's.name', sql<number>`sum(b.balance_minor)::int8`.as('owedMinor')])
          .where('b.termId', '=', termId).where('s.deletedAt', 'is', null).where('s.status', '=', 'active')
          .groupBy(['s.id', 's.name']).having(sql<boolean>`sum(b.balance_minor) > 0`)
          .orderBy(sql`sum(b.balance_minor)`, 'desc').limit(25).execute()
        for (const o of owing) {
          notes.push({ id: `fee_${o.id}_${o.owedMinor}`, kind: 'fee_owed', severity: 'warning', title: 'Outstanding fees',
            body: `${o.name} owes GH₵ ${(o.owedMinor / 100).toFixed(2)} this term`, refId: o.id, refName: o.name })
        }
      }

      // Fees paid online in the last three days: the school hears about them without looking.
      const paidOnline = await tx.selectFrom('payments as p').innerJoin('students as s', 's.id', 'p.studentId')
        .select(['p.id', 'p.amountMinor', 'p.receiptNo', 'p.invoiceId', 's.name'])
        .where('p.paystackReference', 'is not', null).where('p.status', '=', 'success').where('p.deletedAt', 'is', null)
        .where(sql<boolean>`p.paid_at >= now() - interval '3 days'`)
        .orderBy('p.paidAt', 'desc').limit(25).execute()
      for (const p of paidOnline) {
        notes.push({ id: `paid_online_${p.id}`, kind: 'fee_paid_online', severity: 'info', title: 'Fee paid online',
          body: `GH₵ ${(Number(p.amountMinor) / 100).toFixed(2)} received for ${p.name}${p.receiptNo ? ` (receipt ${p.receiptNo})` : ''}`,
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

      // Money a bill didn't need: paid online after the bill was paid or voided,
      // or cash taken offline that the server refused and was kept as credit.
      // Someone should refund it or carry it to next term.
      const credits = await tx.selectFrom('payments as p').innerJoin('students as s', 's.id', 'p.studentId')
        .select(['p.id', 'p.amountMinor', 'p.receiptNo', 'p.studentId', 's.name'])
        .where('p.invoiceId', 'is', null).where('p.status', '=', 'success').where('p.deletedAt', 'is', null)
        .where((eb) => eb.or([eb('p.paystackReference', 'is not', null), eb('p.isProvisional', '=', true)]))
        .where(sql<boolean>`p.paid_at >= now() - interval '120 days'`)
        .orderBy('p.paidAt', 'desc').limit(25).execute()
      for (const c of credits) {
        notes.push({ id: `credit_${c.id}`, kind: 'credit', severity: 'warning', title: 'Credit to sort out',
          body: `GH₵ ${(Number(c.amountMinor) / 100).toFixed(2)} for ${c.name} is not on any bill${c.receiptNo ? ` (receipt ${c.receiptNo})` : ''}. Refund it or carry it to next term.`,
          refId: c.studentId, refName: c.name })
      }
      const overpaid = await tx.selectFrom('invoiceBalances as b').innerJoin('students as s', 's.id', 'b.studentId')
        .innerJoin('studentInvoices as i', 'i.id', 'b.invoiceId')
        .select(['b.invoiceId', 'b.balanceMinor', 'i.invoiceNo', 's.name'])
        .where('b.balanceMinor', '<', 0).where('s.deletedAt', 'is', null)
        .orderBy('b.balanceMinor').limit(25).execute()
      for (const o of overpaid) {
        const over = -Number(o.balanceMinor)
        notes.push({ id: `overpaid_${o.invoiceId}_${over}`, kind: 'credit', severity: 'warning', title: 'Bill overpaid',
          body: `${o.name}’s bill ${o.invoiceNo} was paid GH₵ ${(over / 100).toFixed(2)} more than it needed. Refund the difference or carry it to next term.`,
          refId: o.invoiceId ?? '', refName: o.name })
      }

      if (termId) {

        const weak = await tx.selectFrom('results as r').innerJoin('students as s', 's.id', 'r.studentId')
          .select(['s.id', 's.name', sql<number>`round(avg(r.total), 1)::float8`.as('average')])
          .where('r.termId', '=', termId).where('r.deletedAt', 'is', null).where('s.deletedAt', 'is', null)
          .groupBy(['s.id', 's.name']).having(sql<boolean>`avg(r.total) < 50`)
          .orderBy(sql`avg(r.total)`).limit(25).execute()
        for (const w of weak) {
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
