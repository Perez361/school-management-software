// School fees paid online through Paystack (Phase 6): where the school's money
// goes, starting and confirming payments, refunds, and reconciliation.
//
// Parents will pay from the parents' app (Phase 8); until then the school's
// accountant can start a payment for a parent at the desk. Both use
// startFeeCheckout() and settleFeeCheckout() in lib/fee-payments.ts.
import type { Database } from '@sms/db'
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { FEE_PRICING, priceOnlineFeePayment } from '../fee-pricing.js'
import { activePayoutAccount, feeCheckoutInput, reconcileFees, refundReference, settleFeeCheckout, startFeeCheckout, yesterday } from '../lib/fee-payments.js'
import { AppError, badRequest, conflict, notFound } from '../lib/errors.js'
import { idParams } from '../lib/queries.js'
import type { Paystack, PaystackBank } from '../lib/paystack.js'
import { notifyPaymentReceived, type Push } from '../lib/push.js'

export interface FeePaymentRouteOptions {
  db: Database
  /** null when PAYSTACK_SECRET_KEY is not set: online payment is unavailable. */
  paystack: Paystack | null
  push: Push
  publicUrl: string | null
}

const admins = { access: 'settings' as const }   // payout account and refunds: administrators only
const billing = { access: 'billing' as const }   // administrators and accountants
const reference = z.string().trim().min(5).max(100)
const BANKS_CACHE_MS = 6 * 60 * 60_000

/** Shows only the last 4 digits of an account number. */
const masked = (n: string) => (n.length <= 4 ? n : `${'•'.repeat(Math.min(6, n.length - 4))}${n.slice(-4)}`)

export const feePaymentRoutes: FastifyPluginAsyncZod<FeePaymentRouteOptions> = async (app, { db, paystack, push, publicUrl }) => {
  /** Tells the parent, once, when this call is the one that recorded the payment. */
  const told = (outcome: { fresh: boolean; paymentId: string | null } | null) => {
    if (outcome?.fresh && outcome.paymentId) void notifyPaymentReceived(db, push, outcome.paymentId)
  }
  const unavailable = () => new AppError('unavailable', 'Online payment is not set up on this server yet. Contact support.')
  const needPaystack = () => { if (!paystack) throw unavailable(); return paystack }
  const baseUrl = (request: { protocol: string; host: string }) => (publicUrl ?? `${request.protocol}://${request.host}`).replace(/\/+$/, '')

  const banks = new Map<string, { at: number; list: PaystackBank[] }>()
  async function banksFor(kind: 'bank' | 'mobile_money') {
    const cached = banks.get(kind)
    if (cached && Date.now() - cached.at < BANKS_CACHE_MS) return cached.list
    const list = await needPaystack().listBanks(kind).catch((err) => {
      app.log.warn({ err }, 'Paystack bank list failed')
      throw new AppError('unavailable', 'Could not load the list from Paystack. Try again shortly.')
    })
    banks.set(kind, { at: Date.now(), list })
    return list
  }

  // ── Where the school's online fee payments go ────────────────────────────

  app.get('/payouts', { config: admins }, async (request) => {
    const account = await request.withSchool((tx) => activePayoutAccount(tx, request.staff().schoolId))
    return {
      paymentsEnabled: paystack !== null,
      pricing: FEE_PRICING,
      account: account ? {
        kind: account.kind, bankCode: account.bankCode, bankName: account.bankName,
        accountNumber: masked(account.accountNumber), accountName: account.accountName,
        isActive: account.isActive && !!account.subaccountCode,
      } : null,
    }
  })

  app.get('/payouts/banks', {
    config: admins,
    schema: { querystring: z.object({ kind: z.enum(['bank', 'mobile_money']) }) },
  }, async (request) => banksFor(request.query.kind))

  app.put('/payouts', {
    config: admins,
    schema: {
      body: z.object({
        kind: z.enum(['bank', 'mobile_money']),
        bankCode: z.string().trim().min(1).max(40),
        accountNumber: z.string().trim().regex(/^[0-9]{6,20}$/, 'Use digits only: the account or mobile money number'),
        accountName: z.string().trim().min(2).max(200),
      }),
    },
  }, async (request) => {
    const client = needPaystack()
    const { kind, bankCode, accountNumber, accountName } = request.body
    const bank = (await banksFor(kind)).find((b) => b.code === bankCode)
    if (!bank) throw badRequest(kind === 'mobile_money' ? 'Choose a mobile money provider from the list' : 'Choose a bank from the list')
    const auth = request.staff()

    const { school, existing } = await request.withSchool(async (tx) => ({
      school: await tx.selectFrom('schools').select(['name', 'email', 'phone']).where('id', '=', auth.schoolId).executeTakeFirstOrThrow(),
      existing: await activePayoutAccount(tx, auth.schoolId),
    }))
    const input = {
      businessName: school.name, bankCode, accountNumber, percentageCharge: FEE_PRICING.commissionPercent,
      email: school.email, phone: school.phone,
    }
    const sub = await (existing?.subaccountCode ? client.updateSubaccount(existing.subaccountCode, input) : client.createSubaccount(input))
      .catch((err) => {
        request.log.warn({ err }, 'Paystack subaccount failed')
        throw badRequest(`Paystack did not accept these details: ${(err as Error).message}`)
      })

    return request.withSchool(async (tx) => {
      const values = {
        kind, bankCode, bankName: bank.name, accountNumber, accountName: sub.accountName ?? accountName,
        subaccountCode: sub.subaccountCode, percentageCharge: String(FEE_PRICING.commissionPercent), isActive: sub.active, updatedBy: auth.userId,
      }
      if (existing) await tx.updateTable('schoolPayoutAccounts').set(values).where('id', '=', existing.id).execute()
      else await tx.insertInto('schoolPayoutAccounts').values({ schoolId: auth.schoolId, ...values }).execute()
      await request.audit(tx, { action: existing ? 'payout.update' : 'payout.create', entity: 'school_payout_accounts', data: { kind, bank: bank.name, account: masked(accountNumber) } })
      return { kind, bankCode, bankName: bank.name, accountNumber: masked(accountNumber), accountName: values.accountName, isActive: values.isActive }
    })
  })

  // ── Online payments ──────────────────────────────────────────────────────

  /** What a parent pays online for an amount: the amount plus Paystack's fee. */
  app.get('/fees/online-price', {
    config: billing,
    schema: { querystring: z.object({ amountMinor: z.coerce.number().int().min(100).max(100_000_000_00) }) },
  }, async (request) => priceOnlineFeePayment(request.query.amountMinor))

  app.post('/fees/checkout', {
    config: billing,
    schema: {
      body: z.object({
        invoiceId: z.uuid(),
        /** Defaults to the whole balance. */
        amountMinor: z.number().int().min(100).max(100_000_000_00).optional(),
        /** For Paystack's receipt; defaults to the parent's, then the school's email. */
        email: z.email().optional(),
      }),
    },
  }, async (request) => {
    const client = needPaystack()
    const auth = request.staff()
    const checkout = await request.withSchool(async (tx) => {
      const started = await startFeeCheckout(tx, { schoolId: auth.schoolId, invoiceId: request.body.invoiceId, amountMinor: request.body.amountMinor, email: request.body.email, startedBy: auth.userId })
      await request.audit(tx, { action: 'payment.online_start', entity: 'fee_checkouts', data: { reference: started.reference, amountMinor: started.amountMinor } })
      return started
    })
    try {
      const { authorizationUrl } = await client.initialize(feeCheckoutInput(checkout, auth.schoolId, `${baseUrl(request)}/v1/fees/return`))
      return {
        reference: checkout.reference, authorizationUrl,
        amountMinor: checkout.amountMinor, feeMinor: checkout.feeMinor, chargedMinor: checkout.chargedMinor,
      }
    } catch (err) {
      request.log.error({ err }, 'Paystack fee checkout could not be started')
      await db.withSchool(auth.schoolId, (tx) =>
        tx.updateTable('feeCheckouts').set({ status: 'failed' }).where('reference', '=', checkout.reference).execute())
      throw new AppError('unavailable', 'Paystack could not start the payment. Please try again in a few minutes.')
    }
  })

  app.post('/fees/checkouts/:reference/check', {
    config: billing,
    schema: { params: z.object({ reference }) },
  }, async (request) => {
    const ref = request.params.reference
    const known = await request.withSchool((tx) => tx.selectFrom('feeCheckouts').select('status')
      .where('reference', '=', ref).where('deletedAt', 'is', null).executeTakeFirst())
    if (!known) throw notFound('Payment')
    if (known.status !== 'success' && paystack) {
      const txn = await paystack.verify(ref).catch((err) => {
        request.log.warn({ err }, 'Paystack verify failed')
        throw new AppError('unavailable', 'Could not reach Paystack to check the payment. Try again shortly.')
      })
      const outcome = await request.withSchool((tx) => settleFeeCheckout(tx, ref, txn))
      told(outcome)
      return { status: outcome?.status ?? known.status, receiptNo: outcome?.receiptNo ?? null }
    }
    const outcome = await request.withSchool((tx) => settleFeeCheckout(tx, ref, null))
    return { status: known.status, receiptNo: outcome?.receiptNo ?? null }
  })

  // Paystack sends the payer's browser here after paying.
  app.get('/fees/return', {
    config: { access: 'public', rateLimit: { max: 30, timeWindow: '1 minute' } },
    schema: { querystring: z.object({ reference: reference.optional(), trxref: reference.optional(), to: z.enum(['app']).optional() }) },
  }, async (request, reply) => {
    const ref = request.query.reference ?? request.query.trxref
    let status = 'unknown'
    let receiptNo: string | null = null
    if (ref && paystack) {
      try {
        const known = await db.withBypass((tx) => tx.selectFrom('feeCheckouts').select('status').where('reference', '=', ref).executeTakeFirst())
        if (known) {
          const txn = known.status === 'success' ? null : await paystack.verify(ref)
          const outcome = await db.withBypass((tx) => settleFeeCheckout(tx, ref, txn))
          told(outcome)
          status = outcome?.status ?? known.status
          receiptNo = outcome?.receiptNo ?? null
        }
      } catch (err) {
        request.log.warn({ err }, 'fee payment return: could not confirm the payment')
      }
    }
    // Paid from the parents' app: hand back to the app, which closes its browser and checks.
    const backToApp = request.query.to === 'app' && ref && /^[A-Za-z0-9-]+$/.test(ref) ? `${PARENT_APP_SCHEME}://payment?reference=${ref}` : null
    return reply.type('text/html; charset=utf-8').send(returnPage(status, receiptNo, backToApp))
  })

  // ── Refunds (administrators; online payments only) ───────────────────────

  app.post('/payments/:id/refund', {
    config: admins,
    schema: { params: idParams, body: z.object({ reason: z.string().trim().min(3).max(500) }) },
  }, async (request) => {
    const client = needPaystack()
    const auth = request.staff()
    const payment = await request.withSchool((tx) => tx.selectFrom('payments')
      .select(['id', 'amountMinor', 'status', 'paystackReference', 'receiptNo'])
      .where('id', '=', request.params.id).where('deletedAt', 'is', null).executeTakeFirst())
    if (!payment) throw notFound('Payment')
    if (!payment.paystackReference) throw badRequest('Only online payments can be refunded through Paystack. Reverse a cash payment instead.')
    if (payment.status !== 'success') throw conflict('This payment has already been reversed or refunded')
    const ref = payment.paystackReference

    const refund = await client.refund(ref, request.body.reason, refundReference(payment.id)).catch((err) => {
      request.log.warn({ err }, 'Paystack refund failed')
      throw badRequest(`Paystack did not accept the refund: ${(err as Error).message}`)
    })
    const status = refund.status === 'processed' ? 'processed' : refund.status === 'failed' ? 'failed' : 'pending'
    return request.withSchool(async (tx) => {
      await tx.insertInto('paymentRefunds').values({
        schoolId: auth.schoolId, paymentId: payment.id, amountMinor: payment.amountMinor, reason: request.body.reason,
        paystackRefundId: refund.id, status, requestedBy: auth.userId,
      }).execute()
      // The money is going back, so the invoice is owed again.
      if (status !== 'failed') await tx.updateTable('payments').set({ status: 'reversed' }).where('id', '=', payment.id).execute()
      await request.audit(tx, { action: 'payment.refund', entity: 'payments', entityId: payment.id, data: { reason: request.body.reason, amountMinor: payment.amountMinor, reference: ref, refundStatus: status } })
      return { paymentId: payment.id, receiptNo: payment.receiptNo, refundStatus: status }
    })
  })

  // ── Reconciliation with Paystack ─────────────────────────────────────────

  app.get('/fees/reconciliation', { config: billing }, async (request) =>
    request.withSchool((tx) => tx.selectFrom('feeReconciliations')
      .select(['day', 'checked', 'matched', 'fixed', 'problems', 'ranAt'])
      .where('deletedAt', 'is', null).orderBy('day', 'desc').limit(14).execute()))

  app.post('/fees/reconciliation', {
    config: billing,
    schema: { body: z.object({ day: z.iso.date().optional() }) },
  }, async (request) => {
    const day = request.body.day ?? yesterday()
    if (day > new Date().toISOString().slice(0, 10)) throw badRequest('That day has not happened yet')
    const [result] = await reconcileFees(db, needPaystack(), day, request.staff().schoolId).catch((err) => {
      request.log.warn({ err }, 'fee reconciliation failed')
      throw new AppError('unavailable', 'Could not reach Paystack to compare payments. Try again shortly.')
    })
    return result ?? { schoolId: request.staff().schoolId, day, checked: 0, matched: 0, fixed: 0, problems: [] }
  })
}

/** The parents' app's link scheme (apps/mobile/app.json "scheme"). */
export const PARENT_APP_SCHEME = 'schoolparents'

function returnPage(status: string, receiptNo: string | null, backToApp: string | null = null): string {
  const redirect = backToApp
    ? `<meta http-equiv="refresh" content="1;url=${backToApp}"><script>setTimeout(function(){location.href=${JSON.stringify(backToApp)}},800)</script>`
    : ''
  const [title, text] = status === 'success'
    ? ['Payment received', `Thank you. The school has recorded the payment${receiptNo ? ` (receipt ${receiptNo})` : ''}. You can close this window.`]
    : status === 'failed' || status === 'abandoned'
      ? ['The payment did not go through', 'Nothing was charged. You can try again.']
      : ['Confirming your payment', 'Paystack is confirming the payment. The school sees it as soon as it is confirmed, usually within a minute.']
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>${redirect}
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#faf7f0;font-family:system-ui,sans-serif;color:#1e2a4a}
main{max-width:420px;padding:32px;background:#fff;border:1px solid #e8e1d0;border-radius:14px;text-align:center}
h1{font-family:Georgia,serif;font-size:22px;margin:0 0 12px}p{font-size:15px;line-height:1.5;color:#4a5068;margin:0}</style></head>
<body><main><h1>${title}</h1><p>${text}</p>${backToApp ? `<p style="margin-top:14px"><a href="${backToApp}">Back to the app</a></p>` : ''}</main></body></html>`
}
