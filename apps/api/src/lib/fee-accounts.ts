// What pupils owe and the credit the school keeps for them, read from the
// database. Every route that shows or checks fees asks here.
//
// The invoice_balances view says what was billed and paid on one bill (voided
// bills are not in it), and credit_in_use which credit is paying which bill:
// lib/credit.ts puts it there. payments_kept says how much of a payment the
// school still has: lib/give-back.ts records what went back to the parent. What "owed" and "credit" mean is in @sms/shared/fees;
// the sums over many pupils follow it in SQL: what is owed on one bill is
// never lowered by money paid over another.
import type { Tx } from '@sms/db'
import { addTotals, feeAccount, leftOf, type FeeTotals } from '@sms/shared/fees'
import { sql } from 'kysely'

/** An amount as people read it: "GH₵ 50.00". */
export const cedis = (minor: number) => `GH₵ ${(minor / 100).toFixed(2)}`

// Per bill, for a query where invoice_balances is `b`.
const owed = sql<number>`greatest(b.balance_minor, 0)`
const over = sql<number>`greatest(-b.balance_minor, 0)`
const sum = (amount: typeof owed, of = sql`true`) => sql<number>`coalesce(sum(${amount}) filter (where ${of}), 0)::int8`

/** Whether a bill's term (`t`, in the year `y`) came before this one. */
const before = (termId: string | null) => sql<boolean>`(y.name, t.sequence) < (
  select this_year.name, this_term.sequence from terms this_term
  join academic_years this_year on this_year.id = this_term.academic_year_id
  where this_term.id = ${termId})`

// ── A term ─────────────────────────────────────────────────────────────────

/** What was billed, collected and is still owed on a term's bills, per class. Pupils who left count too. */
export async function termFeesByClass(tx: Tx, termId: string, classId?: string) {
  let query = tx.selectFrom('invoiceBalances as b')
    .innerJoin('students as s', 's.id', 'b.studentId')
    .innerJoin('classes as c', 'c.id', 's.classId')
    .select(['c.id as classId', 'c.name as className', sql<number>`count(*)::int`.as('invoiceCount'),
      sum(sql`b.total_minor`).as('totalMinor'), sum(sql`b.paid_minor`).as('collectedMinor'),
      sum(owed).as('outstandingMinor'), sum(over).as('overpaidMinor')])
    .where('b.termId', '=', termId)
  if (classId) query = query.where('s.classId', '=', classId)
  return query.groupBy(['c.id', 'c.name']).orderBy('c.name').execute()
}

export async function termFees(tx: Tx, termId: string, classId?: string): Promise<FeeTotals & { invoiceCount: number }> {
  const classes = await termFeesByClass(tx, termId, classId)
  return { ...addTotals(classes), invoiceCount: classes.reduce((n, c) => n + c.invoiceCount, 0) }
}

// ── Pupils ─────────────────────────────────────────────────────────────────

/** One pupil's fees over every term, with the payments their credit came from. */
export async function pupilFees(tx: Tx, studentId: string) {
  const bills = await tx.selectFrom('invoiceBalances as b').innerJoin('studentInvoices as i', 'i.id', 'b.invoiceId')
    .select(['i.id', 'i.invoiceNo', sql<number>`b.total_minor::int8`.as('totalMinor'), sql<number>`b.paid_minor::int8`.as('paidMinor')])
    .where('b.studentId', '=', studentId).orderBy('i.issuedAt', 'desc').execute()
  const payments = await tx.selectFrom('payments').select(['id', 'invoiceId', 'receiptNo', 'amountMinor', 'status', 'paidAt'])
    .where('studentId', '=', studentId).where('status', '=', 'success').where('deletedAt', 'is', null)
    .orderBy('paidAt', 'desc').orderBy('id', 'desc').execute()
  return feeAccount(bills, await whereItWent(tx, payments))
}

/** These payments, each with the other bills that credit from it is paying, and what was given back of it. */
export async function whereItWent<P extends { id: string }>(tx: Tx, payments: P[]) {
  const ids = payments.map((p) => p.id)
  const uses = ids.length === 0 ? [] : await tx.selectFrom('creditInUse as u').innerJoin('studentInvoices as i', 'i.id', 'u.invoiceId')
    .select(['u.paymentId', 'i.id as invoiceId', 'i.invoiceNo', sql<number>`u.amount_minor`.as('amountMinor')])
    .where('u.paymentId', 'in', ids).orderBy('u.usedAt').execute()
  const given = ids.length === 0 ? [] : await tx.selectFrom('giveBacks').select(['paymentId', 'id', 'amountMinor', 'method', 'givenOn', 'reason'])
    .where('paymentId', 'in', ids).where('deletedAt', 'is', null).orderBy('givenOn').orderBy('createdAt').execute()
  return payments.map((p) => ({
    ...p,
    usedOn: uses.filter((u) => u.paymentId === p.id).map(({ paymentId: _p, ...use }) => use),
    givenBack: given.filter((g) => g.paymentId === p.id).map(({ paymentId: _p, ...part }) => part),
  }))
}

/** The credit that is paying these bills, and the payment each part came from. */
export async function creditOnBills(tx: Tx, invoiceIds: string[]) {
  if (invoiceIds.length === 0) return []
  return tx.selectFrom('creditInUse')
    .select([sql<string>`id`.as('id'), sql<string>`invoice_id`.as('invoiceId'), sql<string>`payment_id`.as('paymentId'), 'receiptNo',
      sql<number>`amount_minor`.as('amountMinor'), sql<Date>`used_at`.as('usedAt')])
    .where('invoiceId', 'in', invoiceIds).orderBy('usedAt').execute()
}

export interface FeesByTerm extends FeeTotals {
  /** Owed on the bills of the terms before it. */
  earlierOwedMinor: number
}

/** What each of these pupils was billed, paid and owes for a term, and still owes from the terms before it. */
export async function feesForTerm(tx: Tx, studentIds: string[], termId: string): Promise<Map<string, FeesByTerm>> {
  const inTerm = sql`b.term_id = ${termId}`
  const rows = await tx.selectFrom('invoiceBalances as b')
    .innerJoin('terms as t', 't.id', 'b.termId').innerJoin('academicYears as y', 'y.id', 't.academicYearId')
    .select(['b.studentId',
      sum(sql`b.total_minor`, inTerm).as('totalMinor'), sum(sql`b.paid_minor`, inTerm).as('collectedMinor'),
      sum(owed, inTerm).as('outstandingMinor'), sum(over, inTerm).as('overpaidMinor'),
      sum(owed, before(termId)).as('earlierOwedMinor')])
    .where('b.studentId', 'in', studentIds).groupBy('b.studentId').execute()
  return new Map(rows.map(({ studentId, ...fees }) => [studentId!, fees]))
}

/** The pupils who owe the most over every term, those who left included, and how much of it is from before `termId`. */
export async function mostOwing(tx: Tx, termId: string | null, limit: number) {
  return tx.selectFrom('invoiceBalances as b').innerJoin('students as s', 's.id', 'b.studentId')
    .innerJoin('terms as t', 't.id', 'b.termId').innerJoin('academicYears as y', 'y.id', 't.academicYearId')
    .select(['s.id', 's.name', 's.status', sum(owed).as('owedMinor'), sum(owed, before(termId)).as('earlierMinor')])
    .where('s.deletedAt', 'is', null)
    .groupBy(['s.id', 's.name', 's.status']).having(sql<boolean>`sum(${owed}) > 0`)
    .orderBy(sql`sum(${owed})`, 'desc').limit(limit).execute()
}

/** Credit waiting for the school to sort out: bills paid over, and recent payments on no bill. */
export async function creditsToSortOut(tx: Tx, limit: number) {
  const bills = await tx.selectFrom('invoiceBalances as b').innerJoin('students as s', 's.id', 'b.studentId')
    .innerJoin('studentInvoices as i', 'i.id', 'b.invoiceId')
    .select(['i.id as invoiceId', 'i.invoiceNo', 's.id as studentId', 's.name as studentName', sql<number>`${over}::int8`.as('overMinor')])
    .where('b.balanceMinor', '<', 0).where('s.deletedAt', 'is', null)
    .orderBy('b.balanceMinor').limit(limit).execute()
  const left = sql<number>`k.kept_minor - coalesce((select sum(u.amount_minor) from credit_in_use u where u.payment_id = p.id), 0)`
  const payments = await tx.selectFrom('payments as p').innerJoin('paymentsKept as k', 'k.paymentId', 'p.id').innerJoin('students as s', 's.id', 'p.studentId')
    .select(['p.id as paymentId', 'p.receiptNo', 's.id as studentId', 's.name as studentName', sql<number>`(${left})::int8`.as('amountMinor')])
    .where(left, '>', 0)
    .where('p.invoiceId', 'is', null).where('p.status', '=', 'success').where('p.deletedAt', 'is', null)
    .where(sql<boolean>`p.paid_at >= now() - interval '120 days'`)
    .orderBy('p.paidAt', 'desc').limit(limit).execute()
  return { bills, payments }
}

// ── One bill or payment ────────────────────────────────────────────────────

/**
 * A bill and what is still owed on it (0 if it was voided), locked until the
 * transaction ends: a payment recorded at the same time waits, so two can't
 * both pay the same balance.
 */
export async function lockBill(tx: Tx, invoiceId: string) {
  const bill = await tx.selectFrom('studentInvoices').select(['id', 'studentId', 'invoiceNo', 'status'])
    .where('id', '=', invoiceId).where('deletedAt', 'is', null).forUpdate().executeTakeFirst()
  if (!bill) return null
  const balance = await tx.selectFrom('invoiceBalances as b').select(sql<number>`${owed}::int8`.as('owedMinor'))
    .where('b.invoiceId', '=', invoiceId).executeTakeFirst()
  return { ...bill, owedMinor: balance?.owedMinor ?? 0 }
}

/** How much of a recorded payment is credit still to use: what is left of it when it is on no bill, else what it paid over the bill. */
export async function creditIn(tx: Tx, payment: { id: string; invoiceId: string | null; amountMinor: number | string | bigint }): Promise<number> {
  const [{ usedOn, givenBack }] = await whereItWent(tx, [payment])
  const amount = leftOf({ amountMinor: Number(payment.amountMinor), usedOn, givenBack })
  if (!payment.invoiceId) return amount
  const bill = await tx.selectFrom('invoiceBalances as b').select(sql<number>`${over}::int8`.as('overMinor'))
    .where('b.invoiceId', '=', payment.invoiceId).executeTakeFirst()
  return Math.min(amount, bill?.overMinor ?? 0)
}
