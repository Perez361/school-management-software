// Fees: fee items -> invoices (what a student owes for a term) -> payments.
// All amounts are whole pesewas (GHS 1,500.00 = 150000). Balances are always
// calculated from invoice lines and successful payments, never stored.
import type { Database, Tx } from '@sms/db'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { sql } from 'kysely'
import { z } from 'zod'
import { writeAudit, type Actor } from '../lib/actor.js'
import { badRequest, conflict, notFound } from '../lib/errors.js'
import { notifyPaymentReceived, type Push } from '../lib/push.js'
import { idParams, isoDate, mustExist, optionalText, resolveTermId, softDelete } from '../lib/queries.js'
import { nextNumber, pad } from '../lib/school-setup.js'

const money = z.number().int().min(0).max(100_000_000_00)
const positiveMoney = money.min(1, 'Amount must be more than zero')

async function createInvoice(
  tx: Tx,
  schoolId: string,
  input: { id?: string; studentId: string; termId: string; dueOn?: string | null; notes?: string | null; lines: { feeItemId?: string | null; description: string; amountMinor: number }[] },
) {
  const year = new Date().getUTCFullYear()
  const invoiceNo = `INV-${year}-${pad(await nextNumber(tx, schoolId, `invoice:${year}`), 5)}`
  const invoice = await tx.insertInto('studentInvoices').values({
    ...(input.id ? { id: input.id } : {}), schoolId, studentId: input.studentId, termId: input.termId, invoiceNo,
    status: 'issued', issuedAt: new Date(), dueOn: input.dueOn ?? null, notes: input.notes ?? null,
  }).returning('id').executeTakeFirstOrThrow()
  await tx.insertInto('invoiceLines')
    .values(input.lines.map((l) => ({ schoolId, invoiceId: invoice.id, feeItemId: l.feeItemId ?? null, description: l.description, amountMinor: l.amountMinor })))
    .execute()
  return invoice.id
}

function selectInvoices(tx: Tx) {
  return tx.selectFrom('studentInvoices as i')
    .innerJoin('students as s', 's.id', 'i.studentId')
    .innerJoin('classes as c', 'c.id', 's.classId')
    .innerJoin('terms as t', 't.id', 'i.termId')
    .leftJoin('invoiceBalances as b', 'b.invoiceId', 'i.id')
    .select(['i.id', 'i.invoiceNo', 'i.status', 'i.issuedAt', 'i.dueOn', 'i.notes', 'i.termId', 't.name as termName',
      'i.studentId', 's.name as studentName', 's.studentNo', 's.classId', 'c.name as className'])
    .select([
      sql<number>`coalesce(b.total_minor, 0)::int8`.as('totalMinor'),
      sql<number>`coalesce(b.paid_minor, 0)::int8`.as('paidMinor'),
      sql<number>`coalesce(b.balance_minor, 0)::int8`.as('balanceMinor'),
    ])
    .where('i.deletedAt', 'is', null)
}

export const invoiceInput = z.object({
  studentId: z.uuid(),
  termId: z.uuid().optional(),
  dueOn: isoDate.nullish(),
  notes: optionalText(),
  lines: z.array(z.object({
    feeItemId: z.uuid().nullish(),
    description: z.string().trim().min(1).max(200),
    amountMinor: money,
  })).min(1).max(50),
})

/** Bills one student. The desktop chooses the `id`, so sending it twice can't bill them twice. */
export async function billStudent(tx: Tx, actor: Actor, input: z.infer<typeof invoiceInput> & { id?: string }) {
  await mustExist(tx, 'students', input.studentId, 'Student')
  const termId = await resolveTermId(tx, input.termId)
  const id = await createInvoice(tx, actor.schoolId, { ...input, termId })
  await writeAudit(tx, actor, { action: 'invoice.create', entity: 'student_invoices', entityId: id })
  return selectInvoices(tx).where('i.id', '=', id).executeTakeFirstOrThrow()
}

export const paymentInput = z.object({
  studentId: z.uuid(),
  invoiceId: z.uuid().nullish(),
  amountMinor: positiveMoney,
  method: z.enum(['cash', 'mobile_money', 'bank_transfer', 'cheque', 'other']),
  paidAt: z.iso.datetime({ offset: true }).optional(),
  notes: optionalText(),
})

/**
 * Records a payment taken at the school and issues the receipt number.
 * The desktop chooses the `id`, so sending it twice can't record it twice.
 * `isProvisional`: it waited on the computer, so the payer left with a
 * provisional receipt.
 */
export async function recordPayment(
  tx: Tx, actor: Actor,
  input: z.infer<typeof paymentInput> & { id?: string; isProvisional?: boolean },
) {
  const { studentId, invoiceId, amountMinor, method, paidAt, notes, id, isProvisional } = input
  await mustExist(tx, 'students', studentId, 'Student')
  if (invoiceId) {
    // Lock the invoice so two payments recorded at once can't both pass the balance check.
    const invoice = await tx.selectFrom('studentInvoices').select(['studentId', 'status'])
      .where('id', '=', invoiceId).where('deletedAt', 'is', null)
      .forUpdate().executeTakeFirst()
    if (!invoice) throw notFound('Invoice')
    if (invoice.studentId !== studentId) throw badRequest('That invoice belongs to another student')
    if (invoice.status === 'void') throw conflict('That invoice has been voided')
    const { balanceMinor } = await tx.selectFrom('invoiceBalances')
      .select(sql<number>`coalesce(balance_minor, 0)::int8`.as('balanceMinor'))
      .where('invoiceId', '=', invoiceId).executeTakeFirstOrThrow()
    if (amountMinor > balanceMinor) {
      throw conflict(`The payment is more than the balance owed (${balanceMinor} pesewas)`, { balanceMinor })
    }
  }
  const receiptNo = `RCT-${pad(await nextNumber(tx, actor.schoolId, 'receipt'), 6)}`
  const row = await tx.insertInto('payments').values({
    ...(id ? { id } : {}),
    schoolId: actor.schoolId, studentId, invoiceId: invoiceId ?? null, amountMinor, method, status: 'success',
    isProvisional: isProvisional ?? false,
    receiptNo, recordedByUserId: actor.userId, paidAt: paidAt ? new Date(paidAt) : new Date(), notes: notes ?? null,
  }).returning(['id', 'receiptNo', 'studentId', 'invoiceId', 'amountMinor', 'currency', 'method', 'status', 'isProvisional', 'paidAt', 'notes'])
    .executeTakeFirstOrThrow()
  await writeAudit(tx, actor, { action: 'payment.create', entity: 'payments', entityId: row.id, data: { amountMinor, method, invoiceId, offline: !!isProvisional } })
  return row
}

export const feeRoutes: FastifyPluginAsyncZod<{ db: Database; push: Push }> = async (app, { db, push }) => {
  const billing = { access: 'billing' as const }

  // ── Fee items ────────────────────────────────────────────────────────────

  app.get('/fee-items', { config: billing, schema: { querystring: z.object({ termId: z.uuid().optional() }) } }, async (request) =>
    request.withSchool(async (tx) => {
      const termId = await resolveTermId(tx, request.query.termId)
      return tx.selectFrom('feeItems as f')
        .leftJoin('classes as c', 'c.id', 'f.classId')
        .select(['f.id', 'f.name', 'f.amountMinor', 'f.termId', 'f.classId', 'c.name as className', 'f.isActive'])
        .where('f.deletedAt', 'is', null).where('f.termId', '=', termId)
        .orderBy('f.name').execute()
    }))

  const feeItemBody = z.object({
    name: z.string().trim().min(1).max(100),
    amountMinor: money,
    termId: z.uuid().optional(),
    /** Leave empty for a fee every class pays. */
    classId: z.uuid().nullish(),
    isActive: z.boolean().optional(),
  })

  app.post('/fee-items', { config: billing, schema: { body: feeItemBody } }, async (request, reply) => {
    const created = await request.withSchool(async (tx) => {
      const termId = await resolveTermId(tx, request.body.termId)
      if (request.body.classId) await mustExist(tx, 'classes', request.body.classId, 'Class')
      const row = await tx.insertInto('feeItems')
        .values({ schoolId: request.staff().schoolId, ...request.body, termId })
        .returning(['id', 'name', 'amountMinor', 'termId', 'classId', 'isActive']).executeTakeFirstOrThrow()
      await request.audit(tx, { action: 'fee_item.create', entity: 'fee_items', entityId: row.id, data: request.body })
      return row
    })
    return reply.status(201).send(created)
  })

  app.patch('/fee-items/:id', {
    config: billing,
    schema: { params: idParams, body: feeItemBody.omit({ termId: true }).partial() },
  }, async (request) =>
    request.withSchool(async (tx) => {
      if (request.body.classId) await mustExist(tx, 'classes', request.body.classId, 'Class')
      const row = await tx.updateTable('feeItems').set(request.body)
        .where('id', '=', request.params.id).where('deletedAt', 'is', null)
        .returning(['id', 'name', 'amountMinor', 'termId', 'classId', 'isActive']).executeTakeFirst()
      if (!row) throw notFound('Fee item')
      await request.audit(tx, { action: 'fee_item.update', entity: 'fee_items', entityId: row.id, data: request.body })
      return row
    }))

  app.delete('/fee-items/:id', { config: billing, schema: { params: idParams } }, async (request, reply) => {
    await request.withSchool(async (tx) => {
      await softDelete(tx, 'feeItems', request.params.id, 'Fee item')
      await request.audit(tx, { action: 'fee_item.delete', entity: 'fee_items', entityId: request.params.id })
    })
    return reply.status(204).send()
  })

  // ── Invoices ─────────────────────────────────────────────────────────────

  app.get('/invoices', {
    config: billing,
    schema: {
      querystring: z.object({
        termId: z.uuid().optional(),
        classId: z.uuid().optional(),
        studentId: z.uuid().optional(),
        status: z.enum(['paid', 'part_paid', 'unpaid', 'all']).default('all'),
        /** With a studentId: every term, not just one. */
        allTerms: z.stringbool().optional(),
      }),
    },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const { classId, studentId, status, allTerms } = request.query
      if (allTerms && !studentId) throw badRequest('allTerms needs a studentId')
      let query = selectInvoices(tx).where('i.status', '<>', 'void')
      if (!allTerms) query = query.where('i.termId', '=', await resolveTermId(tx, request.query.termId))
      if (classId) query = query.where('s.classId', '=', classId)
      if (studentId) query = query.where('i.studentId', '=', studentId)
      if (status === 'paid') query = query.where(sql<boolean>`coalesce(b.balance_minor, 0) <= 0`)
      if (status === 'part_paid') query = query.where(sql<boolean>`coalesce(b.paid_minor, 0) > 0 and coalesce(b.balance_minor, 0) > 0`)
      if (status === 'unpaid') query = query.where(sql<boolean>`coalesce(b.paid_minor, 0) = 0 and coalesce(b.balance_minor, 0) > 0`)
      return query.orderBy('s.name').execute()
    }))

  app.get('/invoices/:id', { config: billing, schema: { params: idParams } }, async (request) =>
    request.withSchool(async (tx) => {
      const invoice = await selectInvoices(tx).where('i.id', '=', request.params.id).executeTakeFirst()
      if (!invoice) throw notFound('Invoice')
      const lines = await tx.selectFrom('invoiceLines').select(['id', 'feeItemId', 'description', 'amountMinor'])
        .where('invoiceId', '=', invoice.id).where('deletedAt', 'is', null).orderBy('createdAt').execute()
      const payments = await tx.selectFrom('payments')
        .select(['id', 'receiptNo', 'amountMinor', 'method', 'status', 'isProvisional', 'paidAt', 'notes', 'paystackReference'])
        .where('invoiceId', '=', invoice.id).where('deletedAt', 'is', null).orderBy('paidAt').execute()
      return { ...invoice, lines, payments }
    }))

  app.post('/invoices', {
    config: billing,
    schema: { body: invoiceInput },
  }, async (request, reply) => {
    const created = await request.withSchool((tx) => billStudent(tx, request.staff(), request.body))
    return reply.status(201).send(created)
  })

  // Bill every active student (optionally one class) from the term's fee
  // items. Students who already have an invoice for the term are skipped.
  app.post('/invoices/generate', {
    config: billing,
    schema: { body: z.object({ termId: z.uuid().optional(), classId: z.uuid().optional(), dueOn: isoDate.nullish() }) },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const termId = await resolveTermId(tx, request.body.termId)
      const { classId, dueOn } = request.body
      if (classId) await mustExist(tx, 'classes', classId, 'Class')
      const items = await tx.selectFrom('feeItems').select(['id', 'name', 'amountMinor', 'classId'])
        .where('termId', '=', termId).where('isActive', '=', true).where('deletedAt', 'is', null).execute()
      if (items.length === 0) throw badRequest('There are no fee items for this term yet')

      let studentsQuery = tx.selectFrom('students as s').select(['s.id', 's.classId'])
        .where('s.deletedAt', 'is', null).where('s.status', '=', 'active')
        .where((eb) => eb.not(eb.exists(eb.selectFrom('studentInvoices as i').select('i.id')
          .whereRef('i.studentId', '=', 's.id').where('i.termId', '=', termId)
          .where('i.status', '<>', 'void').where('i.deletedAt', 'is', null))))
      if (classId) studentsQuery = studentsQuery.where('s.classId', '=', classId)
      const students = await studentsQuery.execute()

      const schoolId = request.staff().schoolId
      let created = 0
      for (const st of students) {
        const lines = items.filter((f) => f.classId === null || f.classId === st.classId)
          .map((f) => ({ feeItemId: f.id, description: f.name, amountMinor: f.amountMinor }))
        if (lines.length === 0) continue
        await createInvoice(tx, schoolId, { studentId: st.id, termId, dueOn, lines })
        created++
      }
      await request.audit(tx, { action: 'invoice.generate', entity: 'student_invoices', data: { termId, classId, created } })
      return { created }
    }))

  app.post('/invoices/:id/void', {
    config: billing,
    schema: { params: idParams, body: z.object({ reason: z.string().trim().min(3).max(500) }) },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const paid = await tx.selectFrom('payments').select(sql<number>`count(*)::int`.as('n'))
        .where('invoiceId', '=', request.params.id).where('status', '=', 'success').where('deletedAt', 'is', null)
        .executeTakeFirstOrThrow()
      if (paid.n > 0) throw conflict('This invoice has payments. Reverse them before voiding it.')
      const row = await tx.updateTable('studentInvoices').set({ status: 'void' })
        .where('id', '=', request.params.id).where('deletedAt', 'is', null).where('status', '<>', 'void')
        .returning('id').executeTakeFirst()
      if (!row) throw notFound('Invoice')
      await request.audit(tx, { action: 'invoice.void', entity: 'student_invoices', entityId: row.id, data: request.body })
      return selectInvoices(tx).where('i.id', '=', row.id).executeTakeFirstOrThrow()
    }))

  // ── Payments ─────────────────────────────────────────────────────────────
  // Recorded at the school here; online payments arrive through
  // routes/fee-payments.ts with a paystackReference.

  app.get('/payments', {
    config: billing,
    schema: { querystring: z.object({ studentId: z.uuid().optional(), invoiceId: z.uuid().optional(), termId: z.uuid().optional() }) },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const { studentId, invoiceId, termId } = request.query
      let query = tx.selectFrom('payments as p')
        .innerJoin('students as s', 's.id', 'p.studentId')
        .leftJoin('studentInvoices as i', 'i.id', 'p.invoiceId')
        .select(['p.id', 'p.receiptNo', 'p.studentId', 's.name as studentName', 's.studentNo', 'p.invoiceId',
          'i.invoiceNo', 'p.amountMinor', 'p.currency', 'p.method', 'p.status', 'p.isProvisional', 'p.paidAt', 'p.notes', 'p.paystackReference'])
        .where('p.deletedAt', 'is', null)
      if (studentId) query = query.where('p.studentId', '=', studentId)
      if (invoiceId) query = query.where('p.invoiceId', '=', invoiceId)
      if (termId) query = query.where('i.termId', '=', termId)
      return query.orderBy('p.paidAt', 'desc').limit(1000).execute()
    }))

  app.post('/payments', {
    config: billing,
    schema: { body: paymentInput },
  }, async (request, reply) => {
    const created = await request.withSchool((tx) => recordPayment(tx, request.staff(), request.body))
    void notifyPaymentReceived(db, push, created.id)
    return reply.status(201).send(created)
  })


  // Mistakes are corrected by reversing, never by editing or deleting.
  app.post('/payments/:id/reverse', {
    config: billing,
    schema: { params: idParams, body: z.object({ reason: z.string().trim().min(3).max(500) }) },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const online = await tx.selectFrom('payments').select('paystackReference')
        .where('id', '=', request.params.id).where('deletedAt', 'is', null).executeTakeFirst()
      // Reversing an online payment here would leave the parent's money with the school.
      if (online?.paystackReference) throw conflict('This was paid online. Refund it through Paystack instead, so the parent gets the money back.')
      const row = await tx.updateTable('payments').set({ status: 'reversed' })
        .where('id', '=', request.params.id).where('status', '=', 'success').where('deletedAt', 'is', null)
        .returning(['id', 'receiptNo', 'amountMinor', 'status']).executeTakeFirst()
      if (!row) throw notFound('Payment')
      await request.audit(tx, { action: 'payment.reverse', entity: 'payments', entityId: row.id, data: { reason: request.body.reason, amountMinor: row.amountMinor } })
      return row
    }))

  // Totals for a term (optionally one class).
  app.get('/fees/summary', {
    config: billing,
    schema: { querystring: z.object({ termId: z.uuid().optional(), classId: z.uuid().optional() }) },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const termId = await resolveTermId(tx, request.query.termId)
      let query = tx.selectFrom('invoiceBalances as b')
        .innerJoin('students as s', 's.id', 'b.studentId')
        .select([
          sql<number>`coalesce(sum(b.total_minor), 0)::int8`.as('totalMinor'),
          sql<number>`coalesce(sum(b.paid_minor), 0)::int8`.as('collectedMinor'),
          sql<number>`coalesce(sum(greatest(b.balance_minor, 0)), 0)::int8`.as('outstandingMinor'),
          sql<number>`count(*)::int`.as('invoiceCount'),
        ])
        .where('b.termId', '=', termId)
      if (request.query.classId) query = query.where('s.classId', '=', request.query.classId)
      return { termId, ...(await query.executeTakeFirstOrThrow()) }
    }))
}
