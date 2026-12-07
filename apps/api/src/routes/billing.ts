// The school's subscription: what it is on, paying for a period through
// Paystack, and Paystack telling us about payments.
//
// Paying: the desktop asks for a checkout (POST /billing/checkout), opens the
// Paystack page in the browser, and the admin pays by mobile money, card or
// bank. The payment is confirmed by whichever comes first: Paystack's webhook,
// the browser landing on /billing/return, or the desktop checking the
// reference. All three run the same idempotent settlePayment().
import { createHash, randomBytes } from 'node:crypto'
import type { Database, Tx } from '@sms/db'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { billingSummary, settlePayment, type SchoolAccess } from '../lib/billing.js'
import { AppError, badRequest, notFound, unauthorized } from '../lib/errors.js'
import { FEE_PURPOSE, paymentIdFromRefundReference, settleFeeCheckout } from '../lib/fee-payments.js'
import { toTransaction, validPaystackSignature, type Paystack } from '../lib/paystack.js'
import { notifyPaymentReceived, type Push } from '../lib/push.js'

export interface BillingRouteOptions {
  db: Database
  schoolAccess: SchoolAccess
  /** null when PAYSTACK_SECRET_KEY is not set: payment is unavailable. */
  paystack: Paystack | null
  /** Tells parents when the webhook confirms a school-fee payment. */
  push: Push
  webhookSecret: string | null
  /** e.g. https://sms-api-bidh.onrender.com; null: use the address the request came to. */
  publicUrl: string | null
}

// Billing must keep working when the subscription has lapsed: that is how it gets renewed.
const anyStaff = { lapsed: 'allow' as const }
const admins = { access: 'subscription' as const, lapsed: 'allow' as const }

const reference = z.string().trim().min(5).max(100)

export const billingRoutes: FastifyPluginAsyncZod<BillingRouteOptions> = async (app, { db, schoolAccess, paystack, push, webhookSecret, publicUrl }) => {
  async function summary(schoolId: string) {
    const access = await schoolAccess.get(schoolId)
    return db.withSchool(schoolId, (tx) => billingSummary(tx, schoolId, access, paystack !== null))
  }

  const unavailable = () => new AppError('unavailable', 'Online payment is not set up yet. Contact support to renew.')

  // ── What the school is on (every staff member: drives the app's banners) ──
  app.get('/billing', { config: anyStaff }, async (request) => summary(request.staff().schoolId))

  app.get('/billing/plans', { config: admins }, async (request) =>
    request.withSchool((tx) =>
      tx.selectFrom('plans')
        .select(['id', 'code', 'name', 'priceMinor', 'currency', 'billingInterval', 'seatLimit', 'deviceLimit', 'studentLimit'])
        .where('isActive', '=', true).where('isTrial', '=', false)
        .orderBy('priceMinor').execute()))

  app.get('/billing/payments', { config: admins }, async (request) =>
    request.withSchool((tx) =>
      tx.selectFrom('subscriptionPayments as sp')
        .innerJoin('plans as p', 'p.id', 'sp.planId')
        .select(['sp.id', 'sp.reference', 'sp.amountMinor', 'sp.currency', 'sp.status', 'sp.channel', 'sp.paidAt',
          'sp.periodStart', 'sp.periodEnd', 'sp.createdAt', 'p.name as planName'])
        .where('sp.deletedAt', 'is', null)
        .orderBy('sp.createdAt', 'desc').limit(50).execute()))

  // ── Start paying for a period of a plan ──────────────────────────────────
  app.post('/billing/checkout', {
    config: admins,
    schema: { body: z.object({ planId: z.uuid() }) },
  }, async (request) => {
    if (!paystack) throw unavailable()
    const auth = request.staff()
    const checkout = await request.withSchool(async (tx) => {
      const plan = await tx.selectFrom('plans').select(['id', 'code', 'name', 'priceMinor', 'currency'])
        .where('id', '=', request.body.planId).where('isActive', '=', true).where('isTrial', '=', false)
        .executeTakeFirst()
      if (!plan) throw notFound('Plan')
      const user = await tx.selectFrom('users').select('email').where('id', '=', auth.userId).executeTakeFirstOrThrow()
      const school = await tx.selectFrom('schools').select(['code', 'name', 'email']).where('id', '=', auth.schoolId).executeTakeFirstOrThrow()
      const email = user.email ?? school.email
      if (!email) throw badRequest('Add an email address to your account or the school settings, so Paystack can send the receipt.')
      const ref = `SUB-${school.code}-${Date.now().toString(36).toUpperCase()}-${randomBytes(3).toString('hex').toUpperCase()}`
      await tx.insertInto('subscriptionPayments').values({
        schoolId: auth.schoolId, planId: plan.id, reference: ref,
        amountMinor: plan.priceMinor, currency: plan.currency, createdBy: auth.userId,
      }).execute()
      await request.audit(tx, { action: 'subscription.checkout', entity: 'subscription_payments', data: { reference: ref, plan: plan.code } })
      return { plan, email, school, reference: ref }
    })

    try {
      const { authorizationUrl } = await paystack.initialize({
        email: checkout.email,
        amountMinor: checkout.plan.priceMinor,
        currency: checkout.plan.currency,
        reference: checkout.reference,
        callbackUrl: `${(publicUrl ?? `${request.protocol}://${request.host}`).replace(/\/+$/, '')}/v1/billing/return`,
        metadata: {
          purpose: 'subscription', schoolId: auth.schoolId, planId: checkout.plan.id,
          custom_fields: [
            { display_name: 'School', variable_name: 'school', value: `${checkout.school.name} (${checkout.school.code})` },
            { display_name: 'Plan', variable_name: 'plan', value: checkout.plan.name },
          ],
        },
      })
      return { reference: checkout.reference, authorizationUrl }
    } catch (err) {
      request.log.error({ err }, 'Paystack checkout could not be started')
      await db.withSchool(auth.schoolId, (tx) =>
        tx.updateTable('subscriptionPayments').set({ status: 'failed' }).where('reference', '=', checkout.reference).execute())
      throw new AppError('unavailable', 'Paystack could not start the payment. Please try again in a few minutes.')
    }
  })

  // ── Has this payment gone through? (the desktop asks while the admin pays) ─
  app.post('/billing/payments/:reference/check', {
    config: admins,
    schema: { params: z.object({ reference }) },
  }, async (request) => {
    const auth = request.staff()
    const ref = request.params.reference
    const payment = await request.withSchool((tx) =>
      tx.selectFrom('subscriptionPayments').select(['status']).where('reference', '=', ref).where('deletedAt', 'is', null).executeTakeFirst())
    if (!payment) throw notFound('Payment')
    let status = payment.status
    if (status !== 'success' && paystack) {
      const txn = await paystack.verify(ref).catch((err) => {
        request.log.warn({ err }, 'Paystack verify failed')
        throw new AppError('unavailable', 'Could not reach Paystack to check the payment. Try again shortly.')
      })
      const outcome = await request.withSchool((tx) => settlePayment(tx, ref, txn))
      status = outcome?.status ?? status
      if (status === 'success') schoolAccess.forget(auth.schoolId)
    }
    return { status, billing: await summary(auth.schoolId) }
  })

  // ── Paystack sends the payer's browser here after paying ─────────────────
  app.get('/billing/return', {
    config: { access: 'public', rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: { querystring: z.object({ reference: reference.optional(), trxref: reference.optional() }) },
  }, async (request, reply) => {
    const ref = request.query.reference ?? request.query.trxref
    let status = 'unknown'
    if (ref && paystack) {
      try {
        const known = await db.withBypass((tx) =>
          tx.selectFrom('subscriptionPayments').select(['status']).where('reference', '=', ref).executeTakeFirst())
        if (known) {
          status = known.status
          if (status !== 'success') {
            const txn = await paystack.verify(ref)
            const outcome = await db.withBypass((tx) => settlePayment(tx, ref, txn))
            if (outcome) {
              status = outcome.status
              if (status === 'success') schoolAccess.forget(outcome.schoolId)
            }
          }
        }
      } catch (err) {
        request.log.warn({ err }, 'payment return: could not confirm the payment')
      }
    }
    return reply.type('text/html; charset=utf-8').send(returnPage(status))
  })

  // ── Paystack webhooks (signed with the secret key over the raw body) ─────
  await app.register(async (hooks) => {
    hooks.removeContentTypeParser('application/json')
    hooks.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_request, body, done) => done(null, body))

    hooks.post('/webhooks/paystack', { config: { access: 'public' } }, async (request, reply) => {
      if (!webhookSecret) throw unavailable()
      const raw = request.body
      if (!Buffer.isBuffer(raw) || !validPaystackSignature(raw, request.headers['x-paystack-signature'], webhookSecret)) {
        throw unauthorized('Invalid signature')
      }
      let event: { event?: unknown; data?: Record<string, unknown> }
      try {
        event = JSON.parse(raw.toString('utf8'))
      } catch {
        throw badRequest('Invalid JSON')
      }
      const ref = typeof event.data?.reference === 'string' ? event.data.reference : null
      let paidFee: string | null = null
      const outcome = await db.withBypass(async (tx) => {
        // Paystack resends until it gets a 200: process each body once.
        const fresh = await tx.insertInto('paystackEvents')
          .values({ id: createHash('sha256').update(raw).digest('hex'), event: String(event.event ?? 'unknown'), reference: ref, payload: raw.toString('utf8') })
          .onConflict((oc) => oc.column('id').doNothing())
          .returning('id').executeTakeFirst()
        if (!fresh) return null
        if (typeof event.event === 'string' && event.event.startsWith('refund.')) {
          await applyRefundEvent(tx, event.event, event.data ?? {})
          return null
        }
        if (event.event !== 'charge.success' || !ref) return null
        const txn = toTransaction(event.data!)
        // School fees (Phase 6) and subscriptions share the one webhook.
        if (txn.metadata?.purpose === FEE_PURPOSE) {
          const fee = await settleFeeCheckout(tx, ref, txn)
          if (fee?.fresh && fee.paymentId) paidFee = fee.paymentId
          return null
        }
        return settlePayment(tx, ref, txn)
      })
      if (outcome?.status === 'success') schoolAccess.forget(outcome.schoolId)
      if (paidFee) void notifyPaymentReceived(db, push, paidFee)
      return reply.status(200).send({ received: true })
    })
  })
}

/**
 * Paystack's refund.processed / refund.failed events: marks our refund done or
 * failed. The payment is found from our refund reference (RF-<payment id>), or
 * from the refunded transaction's reference; events we can't match are only stored.
 */
async function applyRefundEvent(tx: Tx, name: string, data: Record<string, unknown>) {
  const status = name === 'refund.processed' ? 'processed' : name === 'refund.failed' ? 'failed' : null
  if (!status) return // refund.pending / refund.processing: nothing to change yet
  const nested = data.transaction as { reference?: unknown } | undefined
  const txnRef = typeof data.transaction_reference === 'string' ? data.transaction_reference
    : typeof nested?.reference === 'string' ? nested.reference : null
  const paymentId = paymentIdFromRefundReference(data.reference ?? data.refund_reference)
  const payment = paymentId && /^[0-9a-f-]{36}$/i.test(paymentId)
    ? await tx.selectFrom('payments').select(['id', 'schoolId', 'paystackReference']).where('id', '=', paymentId).executeTakeFirst()
    : txnRef
      ? await tx.selectFrom('payments').select(['id', 'schoolId', 'paystackReference']).where('paystackReference', '=', txnRef).executeTakeFirst()
      : undefined
  if (!payment) return
  const ref = payment.paystackReference
  const refund = await tx.updateTable('paymentRefunds').set({ status })
    .where('paymentId', '=', payment.id).where('status', '=', 'pending')
    .returning('id').executeTakeFirst()
  if (!refund) return
  // A failed refund means the school still has the money: the payment stands.
  if (status === 'failed') await tx.updateTable('payments').set({ status: 'success' }).where('id', '=', payment.id).execute()
  await tx.insertInto('auditLog').values({
    schoolId: payment.schoolId, action: `payment.refund_${status}`, entity: 'payments', entityId: payment.id,
    data: JSON.stringify({ reference: ref }),
  }).execute()
}

function returnPage(status: string): string {
  const [title, text] = status === 'success'
    ? ['Payment received', 'Your school’s subscription has been renewed. You can close this window and go back to the app.']
    : status === 'failed'
      ? ['The payment did not go through', 'Nothing was charged. Go back to the app to try again.']
      : ['Confirming your payment', 'Go back to the app: it updates as soon as Paystack confirms the payment, usually within a minute.']
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#faf7f0;font-family:system-ui,sans-serif;color:#1e2a4a}
main{max-width:420px;padding:32px;background:#fff;border:1px solid #e8e1d0;border-radius:14px;text-align:center}
h1{font-family:Georgia,serif;font-size:22px;margin:0 0 12px}p{font-size:15px;line-height:1.5;color:#4a5068;margin:0}</style></head>
<body><main><h1>${title}</h1><p>${text}</p></main></body></html>`
}
