// @sms/shared/fees: what pupils owe the school, and what the school is keeping
// for them. The API, the desktop app, the PDFs and the parents' app all ask
// here, so they can't disagree.
//
//   Owed              what is left to pay on a pupil's bills
//   Credit            money paid over a bill, or not on any bill
//   Collection rate   how much of what was billed has been paid, in per cent
//
// Money paid over one bill never lowers what is owed on another: the school
// decides what happens to it. So a pupil can owe and have credit at the same
// time, and what was billed − what was paid = owed − credit.
//
// The school can use credit on another of the pupil's bills. The payment it
// came from stays as it was, but that part of it now counts on the other bill:
// a bill's `paidMinor` has the credit used on it, and not what went from it.
// Money the school gave back to the parent counts as paid nowhere.
//
// Amounts are whole pesewas. Leave voided bills out: they count for nothing.

export interface Bill {
  totalMinor: number
  paidMinor: number
}

/** What is left to pay on a bill; 0 when it was paid or overpaid. */
export const owedOn = (bill: Bill): number => Math.max(bill.totalMinor - bill.paidMinor, 0)

/** What was paid on a bill beyond what it needed: credit. */
export const paidOver = (bill: Bill): number => Math.max(bill.paidMinor - bill.totalMinor, 0)

/** Many bills added up, for a class, a school or a term. */
export interface FeeTotals {
  totalMinor: number
  /** All money received on these bills, what was paid over included. */
  collectedMinor: number
  outstandingMinor: number
  /** The part of `collectedMinor` that was paid over. */
  overpaidMinor: number
}

export function addTotals(all: FeeTotals[]): FeeTotals {
  const sum = (key: keyof FeeTotals) => all.reduce((n, t) => n + t[key], 0)
  return {
    totalMinor: sum('totalMinor'), collectedMinor: sum('collectedMinor'),
    outstandingMinor: sum('outstandingMinor'), overpaidMinor: sum('overpaidMinor'),
  }
}

export const addBills = (bills: Bill[]): FeeTotals => addTotals(bills.map((b) => ({
  totalMinor: b.totalMinor, collectedMinor: b.paidMinor, outstandingMinor: owedOn(b), overpaidMinor: paidOver(b),
})))

/**
 * How much of what was billed has been paid, 0 to 100; null when nothing was
 * billed. Money paid over a bill doesn't raise it, and it is only 100 when
 * nothing is owed.
 */
export function collectionRate({ totalMinor, outstandingMinor }: Pick<FeeTotals, 'totalMinor' | 'outstandingMinor'>): number | null {
  if (totalMinor <= 0) return null
  const rate = Math.round(((totalMinor - outstandingMinor) / totalMinor) * 100)
  return outstandingMinor > 0 ? Math.min(rate, 99) : 100
}

export interface FeePayment {
  /** null: on no bill. */
  invoiceId: string | null
  status: string
  amountMinor: number
  /** The other bills that credit from this payment is paying. Missing: none. */
  usedOn?: { amountMinor: number }[]
  /** What the school gave back of it to the parent. Missing: nothing. */
  givenBack?: { amountMinor: number }[]
  paidAt?: string | Date
}

const sumOf = (parts: { amountMinor: number }[] = []) => parts.reduce((n, part) => n + part.amountMinor, 0)

/** How much of a payment is paying other bills, as credit. */
export const usedElsewhere = (payment: Pick<FeePayment, 'usedOn'>): number => sumOf(payment.usedOn)

/** What is left of a payment on its own bill, or on none: the most that can be given back of it. */
export const leftOf = (payment: Pick<FeePayment, 'amountMinor' | 'usedOn' | 'givenBack'>): number =>
  payment.amountMinor - sumOf(payment.usedOn) - sumOf(payment.givenBack)

const time = (payment: FeePayment) => new Date(payment.paidAt ?? 0).getTime()

/** Credit, and where it came from: a payment, and the bill it paid over (null when it is on no bill). */
export interface Credit<B, P> {
  amountMinor: number
  bill: B | null
  /** null when the payments on the bill are not known. */
  payment: P | null
}

/**
 * Everything between one pupil and the school, from all their bills and
 * payments. (Payments on a bill are already in its `paidMinor`, so leaving
 * them out of `payments` only leaves out which of them the credit came from.)
 */
export function feeAccount<B extends Bill & { id: string }, P extends FeePayment>(bills: B[], payments: P[]) {
  const onBills = addBills(bills)
  const withMoney = payments.filter((p) => p.status === 'success' && leftOf(p) > 0)
  const credits: Credit<B, P>[] = []
  for (const bill of bills) {
    let overMinor = paidOver(bill)
    // The last payment on a bill is the one that was too much.
    for (const payment of withMoney.filter((p) => p.invoiceId === bill.id).sort((a, b) => time(b) - time(a))) {
      if (overMinor === 0) break
      const amountMinor = Math.min(overMinor, leftOf(payment))
      credits.push({ amountMinor, bill, payment })
      overMinor -= amountMinor
    }
    if (overMinor > 0) credits.push({ amountMinor: overMinor, bill, payment: null })
  }
  credits.push(...withMoney.filter((p) => p.invoiceId === null).map((payment) => ({ amountMinor: leftOf(payment), bill: null, payment })))
  const creditMinor = credits.reduce((n, c) => n + c.amountMinor, 0)
  return {
    billedMinor: onBills.totalMinor,
    paidMinor: onBills.collectedMinor + creditMinor - onBills.overpaidMinor,
    owedMinor: onBills.outstandingMinor,
    creditMinor,
    credits,
  }
}
