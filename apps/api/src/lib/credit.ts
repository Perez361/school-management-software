// Using a pupil's credit on one of their bills, and taking it off again. Always
// a person's choice (docs/adr/0003), and never by itself.
//
// Credit is money the school already has: what a payment paid over its bill, or
// a payment on no bill (@sms/shared/fees). Using it changes no payment and no
// receipt. A credit_uses row says how much of a payment pays which bill, and
// from then on invoice_balances counts that part there and nowhere else.
import type { Tx } from '@sms/db'
import { writeAudit, type Actor } from './actor.js'
import { conflict, notFound } from './errors.js'
import { cedis, creditOnBills, lockBill, pupilFees } from './fee-accounts.js'
import { softDelete } from './queries.js'

/** What happened to a bill, for telling the parent (notifyCreditMoved in lib/push.ts). */
export interface CreditMove {
  /** false: it was taken off again. */
  used: boolean
  studentId: string
  invoiceNo: string
  amountMinor: number
  /** What is owed on the bill now, and the credit the pupil has now. */
  owedMinor: number
  creditMinor: number
}

/**
 * Pays part or all of a bill with its pupil's credit, the oldest first.
 * The app chooses the `id`, so sending it twice can't use the credit twice:
 * the second time nothing happens and the answer is null.
 */
export async function useCredit(tx: Tx, actor: Actor, { id, invoiceId, amountMinor }: { id: string; invoiceId: string; amountMinor: number }): Promise<CreditMove | null> {
  const bill = await lockBill(tx, invoiceId)
  if (!bill) throw notFound('Invoice')
  if (await tx.selectFrom('creditUses').select('id').where('id', '=', id).where('invoiceId', '=', invoiceId).executeTakeFirst()) return null
  if (bill.status === 'void') throw conflict('That invoice has been voided')
  if (bill.owedMinor === 0) throw conflict('Nothing is owed on this bill any more', { owedMinor: 0 })
  if (amountMinor > bill.owedMinor) throw conflict(`This bill needs only ${cedis(bill.owedMinor)} more`, { owedMinor: bill.owedMinor })

  const credit = await creditByPayment(tx, bill.studentId)
  const creditMinor = credit.reduce((n, c) => n + c.amountMinor, 0)
  if (amountMinor > creditMinor) {
    throw conflict(creditMinor === 0 ? 'This pupil has no credit left' : `This pupil has only ${cedis(creditMinor)} of credit left`, { creditMinor })
  }

  const from: typeof credit = []
  let left = amountMinor
  for (const c of credit) {
    if (left === 0) break
    from.push({ ...c, amountMinor: Math.min(left, c.amountMinor) })
    left -= from.at(-1)!.amountMinor
  }
  await tx.insertInto('creditUses').values(from.map((c, i) => ({
    ...(i === 0 ? { id } : {}), schoolId: actor.schoolId, paymentId: c.paymentId, invoiceId, amountMinor: c.amountMinor, usedByUserId: actor.userId,
  }))).execute()
  await writeAudit(tx, actor, { action: 'credit.use', entity: 'student_invoices', entityId: invoiceId, data: { amountMinor, from } })
  return moved(tx, bill, { used: true, amountMinor })
}

/** Takes one use of credit off its bill: the bill is owed again and the pupil has the credit back. */
export async function takeBackCredit(tx: Tx, actor: Actor, id: string, reason: string): Promise<CreditMove & { invoiceId: string }> {
  const use = await tx.selectFrom('creditUses').select(['invoiceId', 'paymentId', 'amountMinor']).where('id', '=', id).executeTakeFirst()
  const bill = use && await lockBill(tx, use.invoiceId)
  if (!bill) throw notFound('Credit')
  await softDelete(tx, 'creditUses', id, 'Credit')
  await writeAudit(tx, actor, { action: 'credit.take_back', entity: 'student_invoices', entityId: bill.id,
    data: { reason, amountMinor: use.amountMinor, paymentId: use.paymentId } })
  return { invoiceId: bill.id, ...(await moved(tx, bill, { used: false, amountMinor: use.amountMinor })) }
}

/** Refuses to void a bill while credit is paying it. */
export async function refuseIfPaidByCredit(tx: Tx, invoiceId: string): Promise<void> {
  if ((await creditOnBills(tx, [invoiceId])).length > 0) throw conflict('Credit was used on this invoice. Take it off before voiding it.')
}

/**
 * A pupil's credit, payment by payment, the oldest first. Their payments stay
 * locked until the transaction ends: anyone else using, reversing or giving
 * them back waits, so no credit is used twice.
 */
async function creditByPayment(tx: Tx, studentId: string) {
  await tx.selectFrom('payments').select('id').where('studentId', '=', studentId).where('status', '=', 'success').where('deletedAt', 'is', null)
    .orderBy('id').forUpdate().execute()
  const { credits } = await pupilFees(tx, studentId)
  return credits.flatMap(({ amountMinor, payment }) => payment ? [{ amountMinor, payment }] : [])
    .sort((a, b) => a.payment.paidAt.getTime() - b.payment.paidAt.getTime())
    .map(({ amountMinor, payment }) => ({ paymentId: payment.id, receiptNo: payment.receiptNo, amountMinor }))
}

async function moved(tx: Tx, bill: { id: string; studentId: string; invoiceNo: string }, move: { used: boolean; amountMinor: number }): Promise<CreditMove> {
  const { owedMinor } = (await lockBill(tx, bill.id))!
  const { creditMinor } = await pupilFees(tx, bill.studentId)
  return { ...move, studentId: bill.studentId, invoiceNo: bill.invoiceNo, owedMinor, creditMinor }
}
