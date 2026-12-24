// Possible duplicates: two people entering the same money, each unaware of the
// other. (The app sending one payment twice is a different thing, and can't
// happen: see routes/sync.ts.)
//
// A payment taken at the school looks like one already recorded when it is for
// the same pupil and the same amount on the same day, whichever bill or method
// either was entered under. Other days are left out on purpose: many pupils pay
// the same amount daily. Only a person can tell, so it is never refused for
// good: whoever is at the form is asked first, and one that waited on a
// computer is saved and listed until someone settles it.
import type { Tx } from '@sms/db'
import { sql } from 'kysely'

/** What people need to recognise a payment. */
export interface RecordedPayment {
  id: string
  receiptNo: string | null
  amountMinor: number
  method: string
  paidAt: Date
  /** Who recorded it; null for one paid online. */
  recordedBy: string | null
  online: boolean
  invoiceId: string | null
  invoiceNo: string | null
}

const DAY_MS = 24 * 60 * 60 * 1000

// Not those given back in full: that settled them.
const selectRecorded = (tx: Tx) =>
  tx.selectFrom('payments as p')
    .innerJoin('paymentsKept as k', 'k.paymentId', 'p.id')
    .leftJoin('users as u', 'u.id', 'p.recordedByUserId')
    .leftJoin('studentInvoices as i', 'i.id', 'p.invoiceId')
    .select(['p.id', 'p.receiptNo', 'p.amountMinor', 'p.method', 'p.paidAt', 'u.name as recordedBy', 'p.invoiceId', 'i.invoiceNo'])
    .select(sql<boolean>`p.paystack_reference is not null`.as('online'))
    .where('k.keptMinor', '>', 0)

/**
 * The payment this one may be a second record of, if any. `except` are those
 * the person was shown and said are different money. Until the transaction
 * ends nobody else can record a payment for the pupil at the school, so two
 * people saving at the same moment can't miss each other.
 */
export async function findPossibleDuplicate(
  tx: Tx, payment: { studentId: string; amountMinor: number; paidAt: Date }, except: string[] = [],
): Promise<RecordedPayment | undefined> {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`payments:${payment.studentId}`}, 0))`.execute(tx)
  // Ghana's time is UTC, so its days are UTC days.
  const day = new Date(Math.floor(payment.paidAt.getTime() / DAY_MS) * DAY_MS)
  let query = selectRecorded(tx)
    .where('p.studentId', '=', payment.studentId).where('p.amountMinor', '=', payment.amountMinor)
    .where('p.paidAt', '>=', day).where('p.paidAt', '<', new Date(day.getTime() + DAY_MS))
  if (except.length > 0) query = query.where('p.id', 'not in', except)
  return query.orderBy('p.paidAt').limit(1).executeTakeFirst()
}

/** The payments still to be settled, each with the one it may repeat. Reversing either, or giving all of it back, settles it. */
export async function unsettledDuplicates(tx: Tx, limit = 50) {
  const pairs = await tx.selectFrom('payments as p')
    .innerJoin('payments as o', 'o.id', 'p.possibleDuplicateOf')
    .innerJoin('paymentsKept as pk', 'pk.paymentId', 'p.id').innerJoin('paymentsKept as ok', 'ok.paymentId', 'o.id')
    .innerJoin('students as s', 's.id', 'p.studentId')
    .select(['p.id', 'o.id as otherId', 'p.studentId', 's.name as studentName', 's.studentNo'])
    .where('pk.keptMinor', '>', 0).where('ok.keptMinor', '>', 0)
    .orderBy('p.paidAt', 'desc').limit(limit).execute()
  if (pairs.length === 0) return []
  const rows = await selectRecorded(tx).where('p.id', 'in', pairs.flatMap((p) => [p.id, p.otherId])).execute()
  const byId = new Map<string, RecordedPayment>(rows.map((r) => [r.id, r]))
  return pairs.map(({ id, otherId, ...student }) => ({ ...student, payment: byId.get(id)!, other: byId.get(otherId)! }))
}
