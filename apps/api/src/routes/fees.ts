// Fees: fee items -> invoices (what a student owes for a term) -> payments.
// All amounts are whole pesewas (GHS 1,500.00 = 150000). Balances are always
// calculated from invoice lines and successful payments, never stored.
import type { Database, Tx } from '@sms/db'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { sql } from 'kysely'
import { z } from 'zod'
import { writeAudit, type Actor } from '../lib/actor.js'
import { refuseIfPaidByCredit, takeBackCredit, useCredit } from '../lib/credit.js'
import { findPossibleDuplicate, unsettledDuplicates } from '../lib/duplicates.js'
import { badRequest, conflict, notFound } from '../lib/errors.js'
import { creditOnBills, lockBill, pupilFees, termFees, whereItWent } from '../lib/fee-accounts.js'
import { GIVE_BACK_METHODS, giveBack, refuseUnlessWhole, undoGiveBack } from '../lib/give-back.js'
import { notifyCreditMoved, notifyGivenBack, type Push } from '../lib/push.js'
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
export async function billStudent(tx: Tx, actor: Actor, input: z.infer<typeof invoiceInput> & { id: string }) {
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
  /** Payments that looked like this one, which the person says are different money. */
  notDuplicateOf: z.array(z.uuid()).max(20).optional(),
})

/**
 * Records a payment taken at the school and issues the receipt number.
 * The desktop chooses the `id`, so sending it twice can't record it twice.
 * `isProvisional`: it waited on the computer, so the payer left with a
 * provisional receipt.
 *
 * One that looks like a payment already recorded (lib/duplicates.ts) is
 * refused while someone is at the form to ask, unless they already answered
 * with `notDuplicateOf`. One that waited is saved, and listed to be settled.
 */
export async function recordPayment(
  tx: Tx, actor: Actor,
  input: z.infer<typeof paymentInput> & { id: string; isProvisional: boolean },
) {
  const { studentId, invoiceId, amountMinor, method, notes, notDuplicateOf, id, isProvisional } = input
  const paidAt = input.paidAt ? new Date(input.paidAt) : new Date()
  await mustExist(tx, 'students', studentId, 'Student')
  const possibleDuplicate = await findPossibleDuplicate(tx, { studentId, amountMinor, paidAt }, notDuplicateOf)
  // Sent with every refusal: a bill is often full because the same money is already on it.
  const details = possibleDuplicate ? { possibleDuplicate } : {}
  if (invoiceId) {
    const invoice = await lockBill(tx, invoiceId)
    if (!invoice) throw notFound('Invoice')
    if (invoice.studentId !== studentId) throw badRequest('That invoice belongs to another student')
    if (invoice.status === 'void') throw conflict('That invoice has been voided', details)
    const balanceMinor = invoice.owedMinor
    if (amountMinor > balanceMinor) {
      throw conflict(`The payment is more than the balance owed (${balanceMinor} pesewas)`, { ...details, balanceMinor })
    }
  }
  if (possibleDuplicate && !isProvisional) {
    throw conflict('The same amount was already recorded for this pupil on the same day', details)
  }
  const receiptNo = `RCT-${pad(await nextNumber(tx, actor.schoolId, 'receipt'), 6)}`
  const row = await tx.insertInto('payments').values({
    id, schoolId: actor.schoolId, studentId, invoiceId: invoiceId ?? null, amountMinor, method, status: 'success',
    isProvisional, receiptNo, recordedByUserId: actor.userId, paidAt, notes: notes ?? null,
    possibleDuplicateOf: possibleDuplicate?.id ?? null,
  }).returning(['id', 'receiptNo', 'studentId', 'invoiceId', 'amountMinor', 'currency', 'method', 'status', 'isProvisional', 'paidAt', 'notes'])
    .executeTakeFirstOrThrow()
  await writeAudit(tx, actor, { action: 'payment.create', entity: 'payments', entityId: row.id, data: {
    amountMinor, method, invoiceId, offline: isProvisional, possibleDuplicateOf: possibleDuplicate?.id, notDuplicateOf,
  } })
  return row
}

export interface FeeRouteOptions {
  db: Database
  push: Push
}

export const feeRoutes: FastifyPluginAsyncZod<FeeRouteOptions> = async (app, { db, push }) => {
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
        .select(['id', 'receiptNo', 'invoiceId', 'amountMinor', 'method', 'status', 'isProvisional', 'paidAt', 'notes', 'paystackReference'])
        .where('invoiceId', '=', invoice.id).where('deletedAt', 'is', null).orderBy('paidAt').execute()
      const credits = (await creditOnBills(tx, [invoice.id])).map(({ invoiceId: _i, ...credit }) => credit)
      const { creditMinor: pupilCreditMinor } = await pupilFees(tx, invoice.studentId)
      return { ...invoice, lines, payments: await whereItWent(tx, payments), credits, pupilCreditMinor }
    }))

  // One student is billed through routes/sync.ts.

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
      if (!await lockBill(tx, request.params.id)) throw notFound('Invoice')
      await refuseIfPaidByCredit(tx, request.params.id)
      const paid = await tx.selectFrom('paymentsKept').select(sql<number>`count(*)::int`.as('n'))
        .where('invoiceId', '=', request.params.id).where('keptMinor', '>', 0).executeTakeFirstOrThrow()
      if (paid.n > 0) throw conflict('This invoice has payments. Reverse them, or give the money back, before voiding it.')
      const row = await tx.updateTable('studentInvoices').set({ status: 'void' })
        .where('id', '=', request.params.id).where('deletedAt', 'is', null).where('status', '<>', 'void')
        .returning('id').executeTakeFirst()
      if (!row) throw notFound('Invoice')
      await request.audit(tx, { action: 'invoice.void', entity: 'student_invoices', entityId: row.id, data: request.body })
      return selectInvoices(tx).where('i.id', '=', row.id).executeTakeFirstOrThrow()
    }))

  // ── Credit ───────────────────────────────────────────────────────────────
  // Needs a connection: two computers offline could both use the same credit.

  // Pays the bill, or part of it, with its pupil's credit.
  app.post('/invoices/:id/credit', {
    config: billing,
    schema: { params: idParams, body: z.object({ id: z.uuid(), amountMinor: positiveMoney }) },
  }, async (request) => {
    const { move, bill } = await request.withSchool(async (tx) => ({
      move: await useCredit(tx, request.staff(), { ...request.body, invoiceId: request.params.id }),
      bill: await selectInvoices(tx).where('i.id', '=', request.params.id).executeTakeFirstOrThrow(),
    }))
    if (move) void notifyCreditMoved(db, push, move)
    return bill
  })

  // Takes credit off a bill again; `id` is one of the bill's `credits`.
  app.post('/credit-uses/:id/take-back', {
    config: billing,
    schema: { params: idParams, body: z.object({ reason: z.string().trim().min(3).max(500) }) },
  }, async (request) => {
    const { move, bill } = await request.withSchool(async (tx) => {
      const move = await takeBackCredit(tx, request.staff(), request.params.id, request.body.reason)
      return { move, bill: await selectInvoices(tx).where('i.id', '=', move.invoiceId).executeTakeFirstOrThrow() }
    })
    void notifyCreditMoved(db, push, move)
    return bill
  })

  // ── Payments ─────────────────────────────────────────────────────────────
  // Those taken at the school are recorded through routes/sync.ts; online
  // payments arrive through routes/fee-payments.ts with a paystackReference.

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
      return whereItWent(tx, await query.orderBy('p.paidAt', 'desc').limit(1000).execute())
    }))

  // Payments that may be the same money entered twice, until someone settles them:
  // reversed below, or said to be different payments here.
  app.get('/payments/duplicates', { config: billing }, async (request) =>
    request.withSchool((tx) => unsettledDuplicates(tx)))

  app.post('/payments/:id/not-duplicate', { config: billing, schema: { params: idParams } }, async (request, reply) => {
    await request.withSchool(async (tx) => {
      const { id } = request.params
      const row = await tx.selectFrom('payments').select('possibleDuplicateOf')
        .where('id', '=', id).where('possibleDuplicateOf', 'is not', null).where('deletedAt', 'is', null)
        .forUpdate().executeTakeFirst()
      if (!row) throw notFound('Possible duplicate')
      await tx.updateTable('payments').set({ possibleDuplicateOf: null }).where('id', '=', id).execute()
      await request.audit(tx, { action: 'payment.not_duplicate', entity: 'payments', entityId: id, data: { of: row.possibleDuplicateOf } })
    })
    return reply.status(204).send()
  })

  // The school gave the parent money back, in cash or by mobile money, and
  // records it on the payment it came from. Money leaves the school: administrators only.
  app.post('/payments/:id/give-back', {
    config: { access: 'settings' },
    schema: {
      params: idParams,
      body: z.object({
        id: z.uuid(), amountMinor: positiveMoney, method: z.enum(GIVE_BACK_METHODS),
        /** Defaults to today. */
        givenOn: isoDate.optional(),
        reason: z.string().trim().min(3).max(500),
      }),
    },
  }, async (request, reply) => {
    const move = await request.withSchool((tx) => giveBack(tx, request.staff(), { ...request.body, paymentId: request.params.id }))
    if (move) void notifyGivenBack(db, push, move)
    return reply.status(204).send()
  })

  // It was recorded by mistake: the school still has the money.
  app.post('/give-backs/:id/undo', {
    config: { access: 'settings' },
    schema: { params: idParams, body: z.object({ reason: z.string().trim().min(3).max(500) }) },
  }, async (request, reply) => {
    const move = await request.withSchool((tx) => undoGiveBack(tx, request.staff(), request.params.id, request.body.reason))
    void notifyGivenBack(db, push, move)
    return reply.status(204).send()
  })

  // A payment entered by mistake is reversed, never edited or deleted.
  app.post('/payments/:id/reverse', {
    config: billing,
    schema: { params: idParams, body: z.object({ reason: z.string().trim().min(3).max(500) }) },
  }, async (request) =>
    request.withSchool(async (tx) => {
      const online = await tx.selectFrom('payments').select('paystackReference')
        .where('id', '=', request.params.id).where('deletedAt', 'is', null).forUpdate().executeTakeFirst()
      // Reversing an online payment here would leave the parent's money with the school.
      if (online?.paystackReference) throw conflict('This was paid online, so the school has the money. If you gave it back to the parent, record that with “Give back”.')
      await refuseUnlessWhole(tx, request.params.id)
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
      return { termId, ...(await termFees(tx, termId, request.query.classId)) }
    }))
}
