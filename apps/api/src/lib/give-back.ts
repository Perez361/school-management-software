// Giving money back to a parent. The school does it itself, in cash or by
// mobile money, and records it here; fees are never refunded through Paystack,
// because that would take the platform's money (docs/adr/0005).
//
// The payment and its receipt stay as they were. A give_backs row says how much
// of it went back, and from then on payments_kept counts only the rest.
import type { Tx } from '@sms/db'
import { leftOf, usedElsewhere } from '@sms/shared/fees'
import { writeAudit, type Actor } from './actor.js'
import { badRequest, conflict, notFound } from './errors.js'
import { cedis, lockBill, pupilFees, whereItWent } from './fee-accounts.js'
import { softDelete } from './queries.js'

export const GIVE_BACK_METHODS = ['cash', 'mobile_money', 'bank_transfer', 'cheque', 'other'] as const
export type GiveBackMethod = (typeof GIVE_BACK_METHODS)[number]

/** What happened, for telling the parent (notifyGivenBack in lib/push.ts). */
export interface GiveBackMove {
  /** true: the record was a mistake and no longer counts. */
  undone: boolean
  paymentId: string
  studentId: string
  receiptNo: string | null
  amountMinor: number
  method: GiveBackMethod
  /** The bill the payment is on and what is owed on it now; null when it is on none. */
  bill: { invoiceNo: string; owedMinor: number } | null
  /** The credit the pupil has now. */
  creditMinor: number
}

/**
 * A payment, locked until the transaction ends: anyone else using, reversing or
 * giving it back waits. Its bill is locked first, as useCredit() does, so that
 * the two can't wait for each other.
 */
async function lockPayment(tx: Tx, id: string) {
  const found = await tx.selectFrom('payments').select('invoiceId').where('id', '=', id).executeTakeFirst()
  if (found?.invoiceId) await lockBill(tx, found.invoiceId)
  const payment = await tx.selectFrom('payments').select(['id', 'studentId', 'invoiceId', 'receiptNo', 'amountMinor', 'status', 'paidAt'])
    .where('id', '=', id).where('deletedAt', 'is', null).forUpdate().executeTakeFirst()
  if (!payment) throw notFound('Payment')
  return (await whereItWent(tx, [payment]))[0]
}
type LockedPayment = Awaited<ReturnType<typeof lockPayment>>

/**
 * Records money given back from a payment: what is credit, or more, and then
 * its bill is owed again. The app chooses the `id`, so sending it twice can't
 * record it twice: the second time nothing happens and the answer is null.
 */
export async function giveBack(
  tx: Tx, actor: Actor,
  { id, paymentId, amountMinor, method, givenOn, reason }: { id: string; paymentId: string; amountMinor: number; method: GiveBackMethod; givenOn?: string; reason: string },
): Promise<GiveBackMove | null> {
  const payment = await lockPayment(tx, paymentId)
  if (await tx.selectFrom('giveBacks').select('id').where('id', '=', id).where('paymentId', '=', paymentId).executeTakeFirst()) return null
  if (payment.status !== 'success') throw conflict('This payment was reversed or refunded already')
  const leftMinor = leftOf(payment)
  if (amountMinor > leftMinor) {
    if (payment.usedOn.length > 0) {
      const bills = [...new Set(payment.usedOn.map((u) => u.invoiceNo))].join(' and ')
      throw conflict(`Only ${cedis(leftMinor)} of this payment can be given back: ${cedis(usedElsewhere(payment))} of it was used as credit on ${bills}. Take it off there first.`, { leftMinor })
    }
    throw conflict(leftMinor === 0 ? 'All of this payment was given back already' : `Only ${cedis(leftMinor)} of this payment is left to give back`, { leftMinor })
  }
  // Ghana's time is UTC, so its days are UTC days.
  const today = new Date().toISOString().slice(0, 10)
  const day = givenOn ?? today
  if (day > today) throw badRequest('That day has not happened yet')
  if (day < payment.paidAt.toISOString().slice(0, 10)) throw badRequest('The money can’t have been given back before it was paid')

  await tx.insertInto('giveBacks').values({
    id, schoolId: actor.schoolId, paymentId, amountMinor, method, givenOn: day, reason, recordedByUserId: actor.userId,
  }).execute()
  await writeAudit(tx, actor, { action: 'payment.give_back', entity: 'payments', entityId: paymentId, data: { amountMinor, method, givenOn: day, reason } })
  return moved(tx, payment, { undone: false, amountMinor, method })
}

/** Takes back a record made by mistake: the school still has the money. */
export async function undoGiveBack(tx: Tx, actor: Actor, id: string, reason: string): Promise<GiveBackMove> {
  const row = await tx.selectFrom('giveBacks').select(['paymentId', 'amountMinor', 'method']).where('id', '=', id).executeTakeFirst()
  if (!row) throw notFound('Record')
  const payment = await lockPayment(tx, row.paymentId)
  const bill = payment.invoiceId ? await lockBill(tx, payment.invoiceId) : null
  if (bill?.status === 'void') throw conflict(`Bill ${bill.invoiceNo} was cancelled after this, so the money can’t go back on it. Record the payment again instead.`)
  await softDelete(tx, 'giveBacks', id, 'Record')
  await writeAudit(tx, actor, { action: 'payment.give_back_undone', entity: 'payments', entityId: payment.id, data: { reason, amountMinor: row.amountMinor } })
  return moved(tx, payment, { undone: true, amountMinor: row.amountMinor, method: row.method as GiveBackMethod })
}

async function moved(tx: Tx, payment: LockedPayment, move: Pick<GiveBackMove, 'undone' | 'amountMinor' | 'method'>): Promise<GiveBackMove> {
  const bill = payment.invoiceId ? await lockBill(tx, payment.invoiceId) : null
  const { creditMinor } = await pupilFees(tx, payment.studentId)
  return {
    ...move, paymentId: payment.id, studentId: payment.studentId, receiptNo: payment.receiptNo, creditMinor,
    bill: bill && { invoiceNo: bill.invoiceNo, owedMinor: bill.owedMinor },
  }
}

/**
 * Refuses to reverse a payment while part of it is paying another bill or was
 * given back: reversing says the money never came, so nothing can hang on it.
 */
export async function refuseUnlessWhole(tx: Tx, paymentId: string): Promise<void> {
  const [{ usedOn, givenBack }] = await whereItWent(tx, [{ id: paymentId }])
  if (usedOn.length > 0) {
    const bills = [...new Set(usedOn.map((u) => u.invoiceNo))]
    throw conflict(`${cedis(usedElsewhere({ usedOn }))} of this payment was used as credit on ${bills.join(' and ')}. Take it off ${bills.length === 1 ? 'that bill' : 'those bills'} first.`, { usedOn })
  }
  if (givenBack.length > 0) {
    throw conflict(`${cedis(givenBack.reduce((n, g) => n + g.amountMinor, 0))} of this payment was given back. Undo that first.`, { givenBack })
  }
}
