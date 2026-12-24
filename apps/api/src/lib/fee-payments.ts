// School fees paid online through Paystack (Phase 6).
//
//   start    an invoice + amount -> a fee_checkout (pending) and its price:
//            the parent pays the amount plus Paystack's fee (D14); the money
//            is split to the school's subaccount (D12) minus the platform's
//            1.5% (D13).
//   settle   Paystack says the payment succeeded -> a normal payments row with
//            a receipt number, exactly once, whichever path gets there first
//            (webhook, the desktop checking, the parents' app, reconciliation),
//            and the parent is told.
//   reconcile once a day, compare Paystack's payments with ours, fix what can
//            be proven (a payment Paystack confirmed but we never recorded) and
//            list the rest for a person.
//
// Routes use onlineFeePayments() below; each of its functions is one complete
// step, so there is nothing for them to remember afterwards.
import { randomBytes } from 'node:crypto'
import type { Database, Tx } from '@sms/db'
import type { CheckoutAnswer } from '@sms/shared/checkout'
import { priceOnlineFeePayment, type OnlineFeePrice } from '../fee-pricing.js'
import { AppError, badRequest, conflict, notFound } from './errors.js'
import { creditIn, lockBill } from './fee-accounts.js'
import type { Paystack, PaystackTransaction } from './paystack.js'
import { notifyPaymentReceived, type Push } from './push.js'
import { nextNumber, pad } from './school-setup.js'

export const FEE_PURPOSE = 'school_fee'

// Refunds through Paystack were made with these references until docs/adr/0005.
const REFUND_PREFIX = 'RF-'
/** The payment a refund reference of ours belongs to, or null. */
export const paymentIdFromRefundReference = (ref: unknown) =>
  typeof ref === 'string' && ref.startsWith(REFUND_PREFIX) ? ref.slice(REFUND_PREFIX.length) : null

interface StartedCheckout extends OnlineFeePrice {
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

export interface CheckoutRequest {
  schoolId: string
  invoiceId: string
  /** Defaults to the whole balance. */
  amountMinor?: number
  /** For Paystack's receipt; defaults to the parent's, then the school's email. */
  email?: string
  startedBy: string
}

/** Saves what is about to be paid, and its price. Paystack is asked afterwards, outside the transaction. */
async function prepareCheckout(tx: Tx, input: CheckoutRequest): Promise<StartedCheckout> {
  const payout = await activePayoutAccount(tx, input.schoolId)
  if (!payout?.subaccountCode || !payout.isActive) {
    throw new AppError('unavailable', 'This school has not set up where online fee payments should go. An administrator can add it in Settings.')
  }
  const invoice = await lockBill(tx, input.invoiceId)
  if (!invoice) throw notFound('Invoice')
  if (invoice.status === 'void') throw conflict('That invoice has been voided')
  const balanceMinor = invoice.owedMinor
  if (balanceMinor === 0) throw conflict('This invoice is already paid')
  const amountMinor = input.amountMinor ?? balanceMinor
  if (amountMinor > balanceMinor) throw conflict(`That is more than the balance owed (${balanceMinor} pesewas)`, { balanceMinor })
  if (amountMinor < 100) throw badRequest('Online payments must be at least GH₵ 1.00')

  const pupil = await tx.selectFrom('students as s').leftJoin('parents as p', 'p.id', 's.parentId')
    .select(['s.name', 'p.email as parentEmail']).where('s.id', '=', invoice.studentId).executeTakeFirstOrThrow()
  const school = await tx.selectFrom('schools').select(['code', 'name', 'email']).where('id', '=', input.schoolId).executeTakeFirstOrThrow()
  // Paystack needs an email for its receipt. Parents often have none on record:
  // then the school's address gets the receipt (the school issues its own anyway).
  const email = input.email?.trim() || pupil.parentEmail || school.email
  if (!email) throw badRequest('Paystack needs an email address for the receipt. Enter the parent’s email, or add one for the school in Settings.')

  const price = priceOnlineFeePayment(amountMinor)
  const reference = `FEE-${school.code}-${Date.now().toString(36).toUpperCase()}-${randomBytes(3).toString('hex').toUpperCase()}`
  await tx.insertInto('feeCheckouts').values({
    schoolId: input.schoolId, invoiceId: invoice.id, studentId: invoice.studentId, reference,
    amountMinor: price.amountMinor, feeMinor: price.feeMinor, commissionMinor: price.commissionMinor, chargedMinor: price.chargedMinor,
    subaccountCode: payout.subaccountCode, payerEmail: email, startedBy: input.startedBy,
  }).execute()
  await tx.insertInto('auditLog').values({
    schoolId: input.schoolId, userId: input.startedBy, action: 'payment.online_start', entity: 'fee_checkouts',
    data: JSON.stringify({ reference, amountMinor: price.amountMinor }),
  }).execute()
  return {
    ...price, reference, email, currency: 'GHS', subaccountCode: payout.subaccountCode,
    invoiceNo: invoice.invoiceNo, studentName: pupil.name, schoolName: school.name,
  }
}

/** The Paystack checkout settings for a started fee payment. */
function feeCheckoutInput(checkout: StartedCheckout, schoolId: string, callbackUrl: string) {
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

interface FeeOutcome {
  status: 'pending' | 'success' | 'failed' | 'abandoned'
  paymentId: string | null
  receiptNo: string | null
  /** The part of a successful payment the bill no longer needed, kept as credit for the pupil. */
  creditMinor: number
  /** True only for the call that recorded the payment, so the parent is told once. */
  fresh: boolean
}

/**
 * What POST …/checkouts/:reference/check answers, for the school and parents'
 * apps (packages/shared/src/checkout.ts reads it). Paystack's own word for the
 * payment lets them tell "left without paying" from "still confirming".
 */
function checkAnswer(outcome: FeeOutcome | null, known: string, txn: PaystackTransaction | null): CheckoutAnswer {
  return {
    status: (outcome?.status ?? known) as CheckoutAnswer['status'],
    receiptNo: outcome?.receiptNo ?? null,
    paystackStatus: txn?.status ?? null,
    creditMinor: outcome?.creditMinor ?? 0,
  }
}

/** What Paystack calls a payment it is sending back or has sent back, in full or in part. */
const REFUNDED = new Set(['reversal-pending', 'reversed'])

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
async function settleCheckout(tx: Tx, reference: string, txn: PaystackTransaction | null, { final = false } = {}): Promise<FeeOutcome | null> {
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
      status, paymentId: payment?.id ?? null, receiptNo: payment?.receiptNo ?? null,
      creditMinor: payment && status === 'success' ? await creditIn(tx, payment) : 0, fresh: false,
    }
  }
  if (current === 'success' || !txn) return outcome(current)

  if (txn.status !== 'success') {
    if (current === 'pending' && (txn.status === 'failed' || (final && (txn.status === 'abandoned' || REFUNDED.has(txn.status))))) {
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
  const owed = (await lockBill(tx, checkout.invoiceId))?.owedMinor ?? 0
  const amountMinor = Number(checkout.amountMinor)
  const asCredit = owed === 0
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
  return { status: 'success', paymentId: payment.id, receiptNo, creditMinor, fresh: true }
}

// ── The complete steps ─────────────────────────────────────────────────────

export interface FeePaymentDeps {
  db: Database
  /** null when PAYSTACK_SECRET_KEY is not set: online payment is unavailable. */
  paystack: Paystack | null
  push: Push
  log: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void; error: (o: object, m: string) => void }
}

export type OnlineFeePayments = ReturnType<typeof onlineFeePayments>

export function onlineFeePayments({ db, paystack, push, log }: FeePaymentDeps) {
  const needPaystack = () => {
    if (!paystack) throw new AppError('unavailable', 'Online payment is not set up on this server yet. Contact support.')
    return paystack
  }

  /** Applies Paystack's word on a payment and, if that recorded it, tells the parent. `told` settles once that is sent. */
  async function settle(run: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>, reference: string, txn: PaystackTransaction | null, options?: { final: boolean }) {
    const outcome = await run((tx) => settleCheckout(tx, reference, txn, options))
    const told = outcome?.fresh && outcome.paymentId ? notifyPaymentReceived(db, push, outcome.paymentId) : Promise.resolve()
    return { outcome, told }
  }

  return {
    /** Whether this server can take online payments at all. */
    available: paystack !== null,

    /** Starts paying a bill: the payer pays at `authorizationUrl` and Paystack then sends them to `returnTo`. */
    async start({ returnTo, ...input }: CheckoutRequest & { returnTo: string }) {
      const client = needPaystack()
      const checkout = await db.withSchool(input.schoolId, (tx) => prepareCheckout(tx, input))
      const { reference, amountMinor, feeMinor, chargedMinor } = checkout
      try {
        const { authorizationUrl } = await client.initialize(feeCheckoutInput(checkout, input.schoolId, returnTo))
        return { reference, authorizationUrl, amountMinor, feeMinor, chargedMinor }
      } catch (err) {
        log.error({ err, reference }, 'Paystack fee checkout could not be started')
        await db.withSchool(input.schoolId, (tx) =>
          tx.updateTable('feeCheckouts').set({ status: 'failed' }).where('reference', '=', reference).execute())
        throw new AppError('unavailable', 'Paystack could not start the payment. Please try again in a few minutes.')
      }
    },

    /** How a school's payment stands, asking Paystack unless it is already recorded. */
    async check(schoolId: string, reference: string): Promise<CheckoutAnswer> {
      const run = <T>(fn: (tx: Tx) => Promise<T>) => db.withSchool(schoolId, fn)
      const known = await run((tx) => tx.selectFrom('feeCheckouts').select('status')
        .where('reference', '=', reference).where('deletedAt', 'is', null).executeTakeFirst())
      if (!known) throw notFound('Payment')
      const txn = known.status === 'success' || !paystack ? null : await paystack.verify(reference).catch((err) => {
        log.warn({ err, reference }, 'Paystack verify failed')
        throw new AppError('unavailable', 'Could not reach Paystack to check the payment. Try again shortly.')
      })
      const { outcome } = await settle(run, reference, txn)
      return checkAnswer(outcome, known.status, txn)
    },

    /** Paystack told us itself (its webhook). Safe to call again for the same payment. */
    async confirmed(txn: PaystackTransaction): Promise<void> {
      await settle(db.withBypass, txn.reference, txn)
    },

    /** Compares one UTC day with Paystack, for every school or one: see reconcile() below. */
    reconcile: (day: string, onlySchoolId?: string) =>
      reconcile(db, needPaystack(), async (reference, txn, options) => {
        const { outcome, told } = await settle(db.withBypass, reference, txn, options)
        await told
        return outcome?.status ?? null
      }, day, onlySchoolId),
  }
}

// ── Reconciliation ─────────────────────────────────────────────────────────

export interface ReconciliationProblem {
  kind: 'not_recorded' | 'amount_mismatch' | 'not_on_paystack' | 'refunded_on_paystack'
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
async function reconcile(
  db: Database, paystack: Paystack,
  settle: (reference: string, txn: PaystackTransaction, options?: { final: boolean }) => Promise<FeeOutcome['status'] | null>,
  day: string, onlySchoolId?: string,
): Promise<ReconciliationResult[]> {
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
    if (await settle(txn.reference, txn) === 'success') r.fixed++
    else r.problems.push({ kind: 'not_recorded', reference: txn.reference, detail: 'Paystack has this payment as successful but it could not be recorded. Check the amount.' })
  }

  // Our side: payments we recorded that day that Paystack's list did not have.
  const seen = new Set(onPaystack.map((t) => t.reference))
  const ours = await db.withBypass((tx) => {
    let q = tx.selectFrom('feeCheckouts').select(['schoolId', 'reference', 'status', 'createdAt', 'paymentId'])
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
      else if (txn && REFUNDED.has(txn.status)) {
        // Someone refunded it on Paystack's own website. Fine once it is recorded here too.
        const payment = await db.withBypass((tx) => tx.selectFrom('payments as p').leftJoin('giveBacks as g', (j) => j.onRef('g.paymentId', '=', 'p.id').on('g.deletedAt', 'is', null))
          .select(['p.receiptNo', 'p.status', 'g.id as givenBack']).where('p.id', '=', row.paymentId).executeTakeFirst())
        if (payment?.givenBack || payment?.status === 'reversed') r.matched++
        else r.problems.push({ kind: 'refunded_on_paystack', reference: row.reference, detail: `Paystack shows a refund on this payment${payment?.receiptNo ? ` (receipt ${payment.receiptNo})` : ''}, but none is recorded here. Record it with “Give back” on the payment.` })
      }
      else r.problems.push({ kind: 'not_on_paystack', reference: row.reference, detail: `Recorded as paid, but Paystack has it as ${txn?.status ?? 'unknown'}.` })
    } else {
      // A checkout left pending: settle it either way so it stops waiting.
      const status = await settle(row.reference,
        txn ?? { reference: row.reference, status: 'abandoned', amount: 0, currency: 'GHS', channel: null, paidAt: null }, { final: true })
      if (status === 'success') { r.checked++; r.fixed++ }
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
export function startDailyReconciliation(deps: FeePaymentDeps) {
  const { db, log } = deps
  const payments = onlineFeePayments(deps)
  let lastDay: string | null = null
  const tick = async () => {
    const day = yesterday()
    if (day === lastDay) return
    const done = await db.withBypass((tx) => tx.selectFrom('feeReconciliations').select('id').where('day', '=', day).limit(1).executeTakeFirst())
    if (done) { lastDay = day; return }
    const results = await payments.reconcile(day)
    lastDay = day
    log.info({ day, schools: results.length, problems: results.reduce((n, r) => n + r.problems.length, 0) }, 'fee reconciliation ran')
  }
  const run = () => { tick().catch((err) => log.error({ err }, 'fee reconciliation failed')) }
  const first = setTimeout(run, 60_000)
  const timer = setInterval(run, 60 * 60_000)
  timer.unref(); first.unref()
  return () => { clearTimeout(first); clearInterval(timer) }
}
