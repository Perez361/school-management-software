// School fees paid online through Paystack (Phase 6).
//
//   start    an invoice + amount -> a fee_checkout (pending) and its price:
//            the parent pays the amount plus Paystack's fee (D14); the money
//            is split to the school's subaccount (D12) minus the platform's
//            1.5% (D13).
//   settle   Paystack says the payment succeeded -> a normal payments row with
//            a receipt number, exactly once, whichever path gets there first
//            (webhook, the desktop checking, the parents' app, reconciliation).
//   reconcile once a day, compare Paystack's payments with ours, fix what can
//            be proven (a payment Paystack confirmed but we never recorded) and
//            list the rest for a person.
import { randomBytes } from 'node:crypto'
import type { Database, Tx } from '@sms/db'
import type { CheckoutAnswer } from '@sms/shared/checkout'
import { sql } from 'kysely'
import { priceOnlineFeePayment, type OnlineFeePrice } from '../fee-pricing.js'
import { AppError, badRequest, conflict, notFound } from './errors.js'
import type { Paystack, PaystackTransaction } from './paystack.js'
import { notifyPaymentReceived, type Push } from './push.js'
import { nextNumber, pad } from './school-setup.js'

export const FEE_PURPOSE = 'school_fee'

/** Our reference for refunding a payment: one per payment, so a retry can't refund twice. */
export const refundReference = (paymentId: string) => `RF-${paymentId}`
const REFUND_PREFIX = 'RF-'
/** The payment a refund reference of ours belongs to, or null. */
export const paymentIdFromRefundReference = (ref: unknown) =>
  typeof ref === 'string' && ref.startsWith(REFUND_PREFIX) ? ref.slice(REFUND_PREFIX.length) : null

export interface StartedCheckout extends OnlineFeePrice {
  reference: string
  email: string
  currency: string
  subaccountCode: string
  invoiceNo: string
  studentName: string
  schoolName: string
}

/** The school's payout account, if it can take online payments. */
export async function activePayoutAccount(tx: Tx, schoolId: string) {
  return tx.selectFrom('schoolPayoutAccounts')
    .select(['id', 'kind', 'bankCode', 'bankName', 'accountNumber', 'accountName', 'subaccountCode', 'percentageCharge', 'isActive'])
    .where('schoolId', '=', schoolId).where('deletedAt', 'is', null)
    .executeTakeFirst()
}

/**
 * Prepares an online payment toward an invoice. `amountMinor` defaults to the
 * whole balance. Runs inside the school's transaction; the caller then starts
 * the Paystack checkout outside it.
 */
export async function startFeeCheckout(tx: Tx, input: {
  schoolId: string
  invoiceId: string
  amountMinor?: number
  email?: string | null
  startedBy: string | null
}): Promise<StartedCheckout> {
  const payout = await activePayoutAccount(tx, input.schoolId)
  if (!payout?.subaccountCode || !payout.isActive) {
    throw new AppError('unavailable', 'This school has not set up where online fee payments should go. An administrator can add it in Settings.')
  }
  const invoice = await tx.selectFrom('studentInvoices as i')
    .innerJoin('students as s', 's.id', 'i.studentId')
    .leftJoin('parents as p', 'p.id', 's.parentId')
    .select(['i.id', 'i.invoiceNo', 'i.status', 'i.studentId', 's.name as studentName', 'p.email as parentEmail'])
    .where('i.id', '=', input.invoiceId).where('i.deletedAt', 'is', null)
    .forUpdate(['i'])
    .executeTakeFirst()
  if (!invoice) throw notFound('Invoice')
  if (invoice.status === 'void') throw conflict('That invoice has been voided')
  const { balanceMinor } = await tx.selectFrom('invoiceBalances')
    .select(sql<number>`coalesce(balance_minor, 0)::int8`.as('balanceMinor'))
    .where('invoiceId', '=', invoice.id).executeTakeFirstOrThrow()
  if (balanceMinor <= 0) throw conflict('This invoice is already paid')
  const amountMinor = input.amountMinor ?? Number(balanceMinor)
  if (amountMinor > balanceMinor) throw conflict(`That is more than the balance owed (${balanceMinor} pesewas)`, { balanceMinor })
  if (amountMinor < 100) throw badRequest('Online payments must be at least GH₵ 1.00')

  const school = await tx.selectFrom('schools').select(['code', 'name', 'email']).where('id', '=', input.schoolId).executeTakeFirstOrThrow()
  // Paystack needs an email for its receipt. Parents often have none on record:
  // then the school's address gets the receipt (the school issues its own anyway).
  const email = input.email?.trim() || invoice.parentEmail || school.email
  if (!email) throw badRequest('Paystack needs an email address for the receipt. Enter the parent’s email, or add one for the school in Settings.')

  const price = priceOnlineFeePayment(amountMinor)
  const reference = `FEE-${school.code}-${Date.now().toString(36).toUpperCase()}-${randomBytes(3).toString('hex').toUpperCase()}`
  await tx.insertInto('feeCheckouts').values({
    schoolId: input.schoolId, invoiceId: invoice.id, studentId: invoice.studentId, reference,
    amountMinor: price.amountMinor, feeMinor: price.feeMinor, commissionMinor: price.commissionMinor, chargedMinor: price.chargedMinor,
    subaccountCode: payout.subaccountCode, payerEmail: email, startedBy: input.startedBy,
  }).execute()
  return {
    ...price, reference, email, currency: 'GHS', subaccountCode: payout.subaccountCode,
    invoiceNo: invoice.invoiceNo, studentName: invoice.studentName, schoolName: school.name,
  }
}

/** The Paystack checkout settings for a started fee payment. */
export function feeCheckoutInput(checkout: StartedCheckout, schoolId: string, callbackUrl: string) {
  return {
    email: checkout.email,
    amountMinor: checkout.chargedMinor,
    currency: checkout.currency,
    reference: checkout.reference,
    callbackUrl,
    subaccount: checkout.subaccountCode,
    bearer: 'subaccount' as const,
    transactionCharge: checkout.commissionMinor,
    metadata: {
      purpose: FEE_PURPOSE, schoolId,
      custom_fields: [
        { display_name: 'School', variable_name: 'school', value: checkout.schoolName },
        { display_name: 'Student', variable_name: 'student', value: checkout.studentName },
        { display_name: 'Invoice', variable_name: 'invoice', value: checkout.invoiceNo },
      ],
    },
  }
}

export interface FeeOutcome {
  status: 'pending' | 'success' | 'failed' | 'abandoned'
  schoolId: string
  paymentId: string | null
  receiptNo: string | null
  /** The part of a successful payment the bill no longer needed, kept as credit for the pupil. */
  creditMinor: number
  /** True only for the call that recorded the payment (so the parent is told once). */
  fresh: boolean
}

/** What is still owed on an invoice, with the invoice locked so a payment recorded at the same time waits. 0 if voided. */
async function owedOn(tx: Tx, invoiceId: string): Promise<number> {
  await tx.selectFrom('studentInvoices').select('id').where('id', '=', invoiceId).forUpdate().executeTakeFirst()
  const row = await tx.selectFrom('invoiceBalances')
    .select(sql<number>`coalesce(balance_minor, 0)::int8`.as('balanceMinor'))
    .where('invoiceId', '=', invoiceId).executeTakeFirst()
  return Number(row?.balanceMinor ?? 0) // a voided invoice is not in the view: nothing is owed on it
}

/** How much of a recorded payment is credit: all of it when it is on no bill, else what it paid beyond the bill. */
async function creditOf(tx: Tx, payment: { invoiceId: string | null; amountMinor: number | string | bigint }): Promise<number> {
  const amount = Number(payment.amountMinor)
  if (!payment.invoiceId) return amount
  const row = await tx.selectFrom('invoiceBalances')
    .select(sql<number>`coalesce(balance_minor, 0)::int8`.as('balanceMinor'))
    .where('invoiceId', '=', payment.invoiceId).executeTakeFirst()
  return Math.min(amount, Math.max(0, -Number(row?.balanceMinor ?? 0)))
}

/**
 * What POST …/checkouts/:reference/check answers, for the school and parents'
 * apps (packages/shared/src/checkout.ts reads it). Paystack's own word for the
 * payment lets them tell "left without paying" from "still confirming".
 */
export function checkAnswer(outcome: FeeOutcome | null, known: string, txn: PaystackTransaction | null): CheckoutAnswer {
  return {
    status: (outcome?.status ?? known) as CheckoutAnswer['status'],
    receiptNo: outcome?.receiptNo ?? null,
    paystackStatus: txn?.status ?? null,
    creditMinor: outcome?.creditMinor ?? 0,
  }
}

const methodFor = (channel: string | null) =>
  channel === 'mobile_money' ? 'mobile_money' : channel === 'bank' || channel === 'bank_transfer' ? 'bank_transfer' : 'card'

/**
 * Applies what Paystack says about a fee payment. Safe to call any number of
 * times from any path: the checkout row is locked and a success is recorded once.
 *
 * Paystack calls a checkout "abandoned" while the payer is still on its page,
 * so that only closes the checkout when `final` is set (reconciliation, an
 * hour later); a real failure closes it straight away.
 */
export async function settleFeeCheckout(tx: Tx, reference: string, txn: PaystackTransaction | null, { final = false } = {}): Promise<FeeOutcome | null> {
  const checkout = await tx.selectFrom('feeCheckouts')
    .select(['id', 'schoolId', 'invoiceId', 'studentId', 'amountMinor', 'chargedMinor', 'currency', 'status', 'paymentId'])
    .where('reference', '=', reference).where('deletedAt', 'is', null)
    .forUpdate().executeTakeFirst()
  if (!checkout) return null
  const current = checkout.status as FeeOutcome['status']
  const outcome = async (status: FeeOutcome['status']): Promise<FeeOutcome> => {
    const payment = checkout.paymentId
      ? await tx.selectFrom('payments').select(['id', 'receiptNo', 'invoiceId', 'amountMinor']).where('id', '=', checkout.paymentId).executeTakeFirst()
      : undefined
    return {
      status, schoolId: checkout.schoolId, paymentId: payment?.id ?? null, receiptNo: payment?.receiptNo ?? null,
      creditMinor: payment && status === 'success' ? await creditOf(tx, payment) : 0, fresh: false,
    }
  }
  if (current === 'success' || !txn) return outcome(current)

  if (txn.status !== 'success') {
    if (current === 'pending' && (txn.status === 'failed' || (final && (txn.status === 'abandoned' || txn.status === 'reversed')))) {
      const closed = txn.status === 'failed' ? 'failed' : 'abandoned'
      await tx.updateTable('feeCheckouts').set({ status: closed, channel: txn.channel }).where('id', '=', checkout.id).execute()
      return outcome(closed)
    }
    return outcome(current)
  }

  if (txn.amount < checkout.chargedMinor || txn.currency.toUpperCase() !== checkout.currency.toUpperCase()) {
    // The price is fixed when checkout starts, so this should not happen. Record
    // nothing against the invoice; reconciliation lists it for a person.
    await tx.updateTable('feeCheckouts').set({ status: 'failed', channel: txn.channel }).where('id', '=', checkout.id).execute()
    await tx.insertInto('auditLog').values({
      schoolId: checkout.schoolId, action: 'payment.online_mismatch', entity: 'fee_checkouts', entityId: checkout.id,
      data: JSON.stringify({ reference, expected: checkout.chargedMinor, paid: txn.amount, currency: txn.currency }),
    }).execute()
    return outcome('failed')
  }

  // Paystack has the money, so it is always recorded. If the bill was paid
  // meanwhile (cash at the office, say) or voided, it is kept as credit on the
  // pupil's account instead of pushing the bill below zero; if it pays more
  // than was left, the excess shows as credit. Either way the school sees it
  // in its notifications and the parent is told.
  const owed = await owedOn(tx, checkout.invoiceId)
  const amountMinor = Number(checkout.amountMinor)
  const asCredit = owed <= 0
  const creditMinor = asCredit ? amountMinor : Math.max(amountMinor - owed, 0)
  const paidAt = txn.paidAt ?? new Date()
  const receiptNo = `RCT-${pad(await nextNumber(tx, checkout.schoolId, 'receipt'), 6)}`
  const payment = await tx.insertInto('payments').values({
    schoolId: checkout.schoolId, studentId: checkout.studentId, invoiceId: asCredit ? null : checkout.invoiceId,
    amountMinor: checkout.amountMinor, currency: checkout.currency, method: methodFor(txn.channel), status: 'success',
    receiptNo, paystackReference: reference, paidAt,
    notes: asCredit ? 'Paid online through Paystack after the bill was already paid: credit on the pupil’s account' : 'Paid online through Paystack',
  }).returning('id').executeTakeFirstOrThrow()
  await tx.updateTable('feeCheckouts')
    .set({ status: 'success', channel: txn.channel, paidAt, paymentId: payment.id })
    .where('id', '=', checkout.id).execute()
  await tx.insertInto('auditLog').values({
    schoolId: checkout.schoolId, action: 'payment.online', entity: 'payments', entityId: payment.id,
    data: JSON.stringify({ reference, amountMinor: checkout.amountMinor, chargedMinor: txn.amount, channel: txn.channel, creditMinor, asCredit }),
  }).execute()
  return { status: 'success', schoolId: checkout.schoolId, paymentId: payment.id, receiptNo, creditMinor, fresh: true }
}

// ── Reconciliation ─────────────────────────────────────────────────────────

export interface ReconciliationProblem {
  kind: 'not_recorded' | 'amount_mismatch' | 'not_on_paystack'
  reference: string
  detail: string
}

export interface ReconciliationResult {
  schoolId: string
  day: string
  checked: number
  matched: number
  fixed: number
  problems: ReconciliationProblem[]
}

const PENDING_GRACE_MS = 60 * 60_000

/**
 * Compares one UTC day of Paystack's school-fee payments with ours, for every
 * school (or one), and saves the result per school. Payments nobody had
 * confirmed are recorded, and their parents told.
 */
export async function reconcileFees(db: Database, paystack: Paystack, push: Push, day: string, onlySchoolId?: string): Promise<ReconciliationResult[]> {
  const from = new Date(`${day}T00:00:00.000Z`)
  const to = new Date(from.getTime() + 86_400_000)

  // Paystack's side: every successful school-fee payment that day.
  const onPaystack: PaystackTransaction[] = []
  for (let page = 1, pages = 1; page <= pages && page <= 50; page++) {
    const result = await paystack.listTransactions({ from, to, page, perPage: 100 })
    pages = result.pageCount
    onPaystack.push(...result.transactions.filter((t) => t.metadata?.purpose === FEE_PURPOSE && t.status === 'success'
      && (!onlySchoolId || t.metadata?.schoolId === onlySchoolId)))
  }

  const results = new Map<string, ReconciliationResult>()
  const resultFor = (schoolId: string) => {
    let r = results.get(schoolId)
    if (!r) results.set(schoolId, r = { schoolId, day, checked: 0, matched: 0, fixed: 0, problems: [] })
    return r
  }

  for (const txn of onPaystack) {
    const known = await db.withBypass((tx) => tx.selectFrom('feeCheckouts')
      .select(['schoolId', 'status', 'chargedMinor']).where('reference', '=', txn.reference).executeTakeFirst())
    if (!known) continue // not ours (another integration on the same Paystack account, or a test)
    const r = resultFor(known.schoolId)
    r.checked++
    if (known.status === 'success') {
      if (txn.amount !== Number(known.chargedMinor)) {
        r.problems.push({ kind: 'amount_mismatch', reference: txn.reference, detail: `Paystack took ${txn.amount} pesewas; we expected ${known.chargedMinor}.` })
      } else {
        r.matched++
      }
      continue
    }
    const outcome = await db.withBypass((tx) => settleFeeCheckout(tx, txn.reference, txn))
    if (outcome?.fresh && outcome.paymentId) await notifyPaymentReceived(db, push, outcome.paymentId)
    if (outcome?.status === 'success') r.fixed++
    else r.problems.push({ kind: 'not_recorded', reference: txn.reference, detail: 'Paystack has this payment as successful but it could not be recorded. Check the amount.' })
  }

  // Our side: payments we recorded that day that Paystack's list did not have.
  const seen = new Set(onPaystack.map((t) => t.reference))
  const ours = await db.withBypass((tx) => {
    let q = tx.selectFrom('feeCheckouts').select(['schoolId', 'reference', 'status', 'createdAt'])
      .where((eb) => eb.or([
        eb.and([eb('status', '=', 'success'), eb('paidAt', '>=', from), eb('paidAt', '<', to)]),
        eb.and([eb('status', '=', 'pending'), eb('createdAt', '<', new Date(Date.now() - PENDING_GRACE_MS)), eb('createdAt', '>=', new Date(from.getTime() - 86_400_000))]),
      ]))
      .where('deletedAt', 'is', null)
    if (onlySchoolId) q = q.where('schoolId', '=', onlySchoolId)
    return q.execute()
  })
  for (const row of ours) {
    if (seen.has(row.reference)) continue
    const r = resultFor(row.schoolId)
    const txn = await paystack.verify(row.reference)
    if (row.status === 'success') {
      r.checked++
      if (txn?.status === 'success') r.matched++ // paid near midnight: on Paystack's other day
      else r.problems.push({ kind: 'not_on_paystack', reference: row.reference, detail: `Recorded as paid, but Paystack has it as ${txn?.status ?? 'unknown'}.` })
    } else {
      // A checkout left pending: settle it either way so it stops waiting.
      const outcome = await db.withBypass((tx) => settleFeeCheckout(tx, row.reference,
        txn ?? { reference: row.reference, status: 'abandoned', amount: 0, currency: 'GHS', channel: null, paidAt: null }, { final: true }))
      if (outcome?.fresh && outcome.paymentId) await notifyPaymentReceived(db, push, outcome.paymentId)
      if (outcome?.status === 'success') { r.checked++; r.fixed++ }
    }
  }

  // Schools with a payout account get a row every day, so they can see it ran.
  const schools = await db.withBypass((tx) => {
    let q = tx.selectFrom('schoolPayoutAccounts').select('schoolId').where('deletedAt', 'is', null).where('isActive', '=', true)
    if (onlySchoolId) q = q.where('schoolId', '=', onlySchoolId)
    return q.execute()
  })
  for (const s of schools) resultFor(s.schoolId)

  for (const r of results.values()) {
    await db.withBypass((tx) => tx.insertInto('feeReconciliations')
      .values({ schoolId: r.schoolId, day, checked: r.checked, matched: r.matched, fixed: r.fixed, problems: JSON.stringify(r.problems), ranAt: new Date() })
      .onConflict((oc) => oc.columns(['schoolId', 'day']).doUpdateSet({
        checked: r.checked, matched: r.matched, fixed: r.fixed, problems: JSON.stringify(r.problems), ranAt: new Date(),
      }))
      .execute())
  }
  return [...results.values()]
}

/** Yesterday as YYYY-MM-DD (UTC). */
export const yesterday = (now = new Date()) => new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10)

/**
 * Runs yesterday's reconciliation once a day while the API is up. The free
 * Render plan sleeps when idle, so this checks every hour and catches up on
 * the next wake; a missed day can also be run from the desktop.
 */
export function startDailyReconciliation(db: Database, paystack: Paystack, push: Push, log: { info: (o: object, m: string) => void; error: (o: object, m: string) => void }) {
  let lastDay: string | null = null
  const tick = async () => {
    const day = yesterday()
    if (day === lastDay) return
    const done = await db.withBypass((tx) => tx.selectFrom('feeReconciliations').select('id').where('day', '=', day).limit(1).executeTakeFirst())
    if (done) { lastDay = day; return }
    const results = await reconcileFees(db, paystack, push, day)
    lastDay = day
    log.info({ day, schools: results.length, problems: results.reduce((n, r) => n + r.problems.length, 0) }, 'fee reconciliation ran')
  }
  const run = () => { tick().catch((err) => log.error({ err }, 'fee reconciliation failed')) }
  const first = setTimeout(run, 60_000)
  const timer = setInterval(run, 60 * 60_000)
  timer.unref(); first.unref()
  return () => { clearTimeout(first); clearInterval(timer) }
}
