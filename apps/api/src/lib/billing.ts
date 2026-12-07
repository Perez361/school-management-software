// What a school has paid for, and what that allows.
//
// Each school has one subscription row: its plan and the date its trial or
// last paid period ends. From that date:
//   before it              full access
//   up to 14 days after    read-only (everything can be viewed, nothing changed)
//   later                  locked (only the subscription page and account security)
// Data is never deleted. A payment extends the date by one period of the plan.
import type { Database, Tx } from '@sms/db'
import { sql } from 'kysely'
import { INTERVAL_MONTHS, PLANS, TRIAL, type BillingInterval, type PlanDefinition } from '../plans.js'
import { planLimit } from './errors.js'
import type { PaystackTransaction } from './paystack.js'

export const READ_ONLY_DAYS = 14
const DAY = 86_400_000

export type Access = 'full' | 'read_only' | 'locked' | 'suspended'

export interface AccessInfo {
  access: Access
  /** When the trial or the paid period ends (or ended). */
  endsAt: Date | null
  /** When the school is locked if it has not paid by then. */
  lockedFrom: Date | null
}

export function accessFor(input: { schoolStatus: string; endsAt: Date | null }, now = new Date()): AccessInfo {
  const { schoolStatus, endsAt } = input
  const lockedFrom = endsAt ? new Date(endsAt.getTime() + READ_ONLY_DAYS * DAY) : null
  const info = (access: Access): AccessInfo => ({ access, endsAt, lockedFrom })
  if (schoolStatus === 'suspended' || schoolStatus === 'closed') return info('suspended')
  if (!endsAt || now < endsAt) return info('full')
  if (now < lockedFrom!) return info('read_only')
  return info('locked')
}

/** Adds calendar months in UTC; 31 Jan + 1 month = 28/29 Feb. */
export function addMonths(date: Date, months: number): Date {
  const d = new Date(date)
  const day = d.getUTCDate()
  d.setUTCDate(1)
  d.setUTCMonth(d.getUTCMonth() + months)
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate()
  d.setUTCDate(Math.min(day, lastDay))
  return d
}

/** e.g. "7 Jan 2027", in Ghana time. */
export function formatDay(date: Date): string {
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Africa/Accra' }).format(date)
}

/**
 * Every request checks the school's access; this keeps the answer for a
 * short time so that is not a database query each time. Payments clear it.
 */
export class SchoolAccess {
  private cache = new Map<string, { at: number; info: AccessInfo }>()

  constructor(private db: Database, private ttlMs = 30_000) {}

  async get(schoolId: string): Promise<AccessInfo> {
    const hit = this.cache.get(schoolId)
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.info
    const row = await this.db.withSchool(schoolId, (tx) =>
      tx.selectFrom('schools as s')
        .leftJoin('subscriptions as sub', (j) => j.onRef('sub.schoolId', '=', 's.id').on('sub.deletedAt', 'is', null))
        .select(['s.status', 's.trialEndsAt', 'sub.currentPeriodEnd'])
        .where('s.id', '=', schoolId)
        .orderBy('sub.createdAt', 'desc')
        .executeTakeFirst())
    const info = accessFor({ schoolStatus: row?.status ?? 'closed', endsAt: row?.currentPeriodEnd ?? row?.trialEndsAt ?? null })
    if (this.ttlMs > 0) this.cache.set(schoolId, { at: Date.now(), info })
    return info
  }

  forget(schoolId: string): void {
    this.cache.delete(schoolId)
  }
}

// ── Plans and limits ─────────────────────────────────────────────────────────

const planColumns = [
  'p.id', 'p.code', 'p.name', 'p.isTrial', 'p.priceMinor', 'p.currency', 'p.billingInterval',
  'p.seatLimit', 'p.deviceLimit', 'p.studentLimit',
] as const

/** The school's current plan (the trial plan if it has no subscription yet). */
export async function currentPlan(tx: Tx, schoolId: string) {
  const plan = await tx.selectFrom('subscriptions as sub')
    .innerJoin('plans as p', 'p.id', 'sub.planId')
    .select(planColumns)
    .where('sub.schoolId', '=', schoolId).where('sub.deletedAt', 'is', null)
    .orderBy('sub.createdAt', 'desc')
    .executeTakeFirst()
  return plan ?? tx.selectFrom('plans as p').select(planColumns).where('p.isTrial', '=', true).executeTakeFirstOrThrow()
}

export type LimitKind = 'seats' | 'devices' | 'students'

/** How much of each limit the school is using. */
export async function usage(tx: Tx, schoolId: string): Promise<Record<LimitKind, number>> {
  const count = sql<number>`count(*)::int`.as('n')
  const seats = await tx.selectFrom('users').select(count)
    .where('schoolId', '=', schoolId).where('role', 'in', ['school_admin', 'teacher', 'accountant'])
    .where('status', '=', 'active').where('deletedAt', 'is', null).executeTakeFirstOrThrow()
  const devices = await tx.selectFrom('devices').select(count)
    .where('schoolId', '=', schoolId).where('revokedAt', 'is', null).where('deletedAt', 'is', null).executeTakeFirstOrThrow()
  const students = await tx.selectFrom('students').select(count)
    .where('schoolId', '=', schoolId).where('status', '=', 'active').where('deletedAt', 'is', null).executeTakeFirstOrThrow()
  return { seats: seats.n, devices: devices.n, students: students.n }
}

const LIMIT_OF = { seats: 'seatLimit', devices: 'deviceLimit', students: 'studentLimit' } as const

const LIMIT_MESSAGE: Record<LimitKind, (limit: number) => string> = {
  seats: (n) => `Your plan allows ${n} staff logins and all are in use. Disable a login that is no longer needed, or upgrade the plan on the Subscription page.`,
  devices: (n) => `Your plan allows ${n} computers and all are in use. An administrator can remove an old computer in Settings, or upgrade the plan on the Subscription page.`,
  students: (n) => `Your plan allows ${n} active students. Upgrade the plan on the Subscription page to add more.`,
}

/**
 * How many more of `kind` the plan allows, holding a lock so two requests
 * cannot both take the last place. Call inside the transaction that adds it.
 */
export async function room(tx: Tx, schoolId: string, kind: LimitKind) {
  await sql`select pg_advisory_xact_lock(hashtextextended(${`limit:${kind}:${schoolId}`}, 0))`.execute(tx)
  const plan = await currentPlan(tx, schoolId)
  const limit = plan[LIMIT_OF[kind]]
  const used = (await usage(tx, schoolId))[kind]
  return { limit, used, full: limit !== null && used >= limit }
}

/** Refuses adding one more of `kind` when the plan is full. */
export async function assertRoom(tx: Tx, schoolId: string, kind: LimitKind): Promise<void> {
  const r = await room(tx, schoolId, kind)
  if (r.full) throw limitError(kind, r.limit!, r.used)
}

export function limitError(kind: LimitKind, limit: number, used: number, extra: Record<string, unknown> = {}) {
  return planLimit(LIMIT_MESSAGE[kind](limit), { kind, limit, used, ...extra })
}

/** What the desktop shows on the Subscription page and in its banners. */
export async function billingSummary(tx: Tx, schoolId: string, access: AccessInfo, paymentsEnabled: boolean) {
  return {
    ...access,
    plan: await currentPlan(tx, schoolId),
    usage: await usage(tx, schoolId),
    paymentsEnabled,
  }
}

// ── Plans file -> plans table ─────────────────────────────────────────────────

/** Writes src/plans.ts into the plans table (run when the API starts). */
export async function syncPlans(db: Database, plans: PlanDefinition[] = PLANS, trial = TRIAL): Promise<string[]> {
  const offered = plans.filter((p) => p.priceGhs !== null)
  const codes = new Set<string>()
  for (const p of offered) {
    if (p.code === 'trial' || p.code.startsWith('test-')) throw new Error(`Plan code "${p.code}" is reserved`)
    if (codes.has(p.code)) throw new Error(`Plan code "${p.code}" is used twice`)
    if (!(p.priceGhs! > 0)) throw new Error(`Plan "${p.code}" needs a price above 0`)
    if (!(p.interval in INTERVAL_MONTHS)) throw new Error(`Plan "${p.code}" has an unknown interval "${p.interval}"`)
    codes.add(p.code)
  }
  await db.withBypass(async (tx) => {
    await tx.updateTable('plans')
      .set({ seatLimit: trial.seatLimit, deviceLimit: trial.deviceLimit, studentLimit: trial.studentLimit, updatedAt: new Date() })
      .where('isTrial', '=', true).execute()
    for (const p of offered) {
      const values = {
        name: p.name,
        priceMinor: Math.round(p.priceGhs! * 100),
        billingInterval: p.interval,
        seatLimit: p.seatLimit,
        deviceLimit: p.deviceLimit,
        studentLimit: p.studentLimit,
        isActive: true,
      }
      await tx.insertInto('plans').values({ code: p.code, ...values })
        .onConflict((oc) => oc.column('code').doUpdateSet({ ...values, updatedAt: new Date() }))
        .execute()
    }
    // Plans taken out of the file stop being offered (test plans belong to the tests).
    let retired = tx.updateTable('plans').set({ isActive: false, updatedAt: new Date() })
      .where('isTrial', '=', false).where('isActive', '=', true).where('code', 'not like', 'test-%')
    if (codes.size > 0) retired = retired.where('code', 'not in', [...codes])
    await retired.execute()
  })
  return [...codes]
}

// ── Payments ─────────────────────────────────────────────────────────────────

export interface PaymentOutcome {
  status: 'pending' | 'success' | 'failed' | 'abandoned'
  schoolId: string
}

/**
 * Records what Paystack says about one of our checkout references. On the
 * first success it moves the school onto the plan it paid for and extends its
 * paid-until date by one period (from when it was due, or from the payment if
 * it had already lapsed). Safe to call any number of times. Returns null for
 * references that are not subscription payments.
 */
export async function settlePayment(tx: Tx, reference: string, txn: PaystackTransaction | null): Promise<PaymentOutcome | null> {
  const payment = await tx.selectFrom('subscriptionPayments')
    .select(['id', 'schoolId', 'planId', 'amountMinor', 'currency', 'status'])
    .where('reference', '=', reference).where('deletedAt', 'is', null)
    .forUpdate().executeTakeFirst()
  if (!payment) return null
  const outcome = (status: PaymentOutcome['status']): PaymentOutcome => ({ status, schoolId: payment.schoolId })
  const current = payment.status as PaymentOutcome['status']
  if (current === 'success' || !txn) return outcome(current)

  if (txn.status !== 'success') {
    if (txn.status === 'failed' && current === 'pending') {
      await tx.updateTable('subscriptionPayments').set({ status: 'failed', channel: txn.channel }).where('id', '=', payment.id).execute()
      return outcome('failed')
    }
    return outcome(current)
  }

  if (txn.amount < payment.amountMinor || txn.currency.toUpperCase() !== payment.currency.toUpperCase()) {
    // The amount is fixed when checkout starts, so this should not happen;
    // leave it for the platform owner to look at rather than guess.
    await tx.updateTable('subscriptionPayments').set({ status: 'failed', channel: txn.channel }).where('id', '=', payment.id).execute()
    await tx.insertInto('auditLog').values({
      schoolId: payment.schoolId, action: 'subscription.payment_mismatch', entity: 'subscription_payments', entityId: payment.id,
      data: JSON.stringify({ reference, expected: payment.amountMinor, paid: txn.amount, currency: txn.currency }),
    }).execute()
    return outcome('failed')
  }

  const plan = await tx.selectFrom('plans').select(['billingInterval']).where('id', '=', payment.planId).executeTakeFirstOrThrow()
  const sub = await tx.selectFrom('subscriptions').select(['id', 'currentPeriodEnd'])
    .where('schoolId', '=', payment.schoolId).where('deletedAt', 'is', null)
    .orderBy('createdAt', 'desc').forUpdate().executeTakeFirst()
  const paidAt = txn.paidAt ?? new Date()
  const periodStart = sub?.currentPeriodEnd && sub.currentPeriodEnd > paidAt ? sub.currentPeriodEnd : paidAt
  const periodEnd = addMonths(periodStart, INTERVAL_MONTHS[plan.billingInterval as BillingInterval])

  if (sub) {
    await tx.updateTable('subscriptions')
      .set({ planId: payment.planId, status: 'active', currentPeriodEnd: periodEnd })
      .where('id', '=', sub.id).execute()
  } else {
    await tx.insertInto('subscriptions')
      .values({ schoolId: payment.schoolId, planId: payment.planId, status: 'active', currentPeriodEnd: periodEnd })
      .execute()
  }
  await tx.updateTable('schools').set({ status: 'active' })
    .where('id', '=', payment.schoolId).where('status', 'in', ['trial', 'past_due']).execute()
  await tx.updateTable('subscriptionPayments')
    .set({ status: 'success', channel: txn.channel, paidAt, periodStart, periodEnd })
    .where('id', '=', payment.id).execute()
  await tx.insertInto('auditLog').values({
    schoolId: payment.schoolId, action: 'subscription.paid', entity: 'subscription_payments', entityId: payment.id,
    data: JSON.stringify({ reference, amountMinor: txn.amount, periodEnd: periodEnd.toISOString() }),
  }).execute()
  return outcome('success')
}
