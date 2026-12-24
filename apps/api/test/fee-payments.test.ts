// School fees paid online (Phase 6): the school's payout account, the price
// the parent pays, Paystack confirming payments (faked here), and
// reconciliation.
import { createHmac, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { priceOnlineFeePayment } from '../src/fee-pricing.js'
import { addParentWithApp, addStaffLogin, as, fakePaystack, fakePush, hasDatabase, setUp, signUpSchool, TEST_PAYSTACK_KEY, type TestContext, type TestSchool } from './helpers.js'

describe('online fee price', () => {
  it('adds Paystack’s fee on top for the parent and takes 1.5% for the platform', () => {
    // GH₵ 1,000.00 owed: the parent pays 1,000 / (1 - 0.0195) + 0.01.
    expect(priceOnlineFeePayment(100_000)).toEqual({ amountMinor: 100_000, feeMinor: 1_990, commissionMinor: 1_500, chargedMinor: 101_990 })
    // Paystack keeps 1.95% of what it charged, and the invoice amount is left.
    const p = priceOnlineFeePayment(37_550)
    expect(p.chargedMinor - Math.round(p.chargedMinor * 0.0195)).toBeGreaterThanOrEqual(p.amountMinor)
    expect(p.commissionMinor).toBe(563)
  })
})

describe.skipIf(!hasDatabase)('school fees paid online', () => {
  const paystack = fakePaystack()
  const phones = fakePush()
  let ctx: TestContext
  let school: TestSchool
  let admin: ReturnType<typeof as>
  let accountant: ReturnType<typeof as>
  let studentId: string
  let parent: Awaited<ReturnType<typeof addParentWithApp>> | undefined

  function webhook(body: unknown) {
    const raw = JSON.stringify(body)
    return ctx.app.inject({
      method: 'POST', url: '/v1/webhooks/paystack', payload: raw,
      headers: { 'content-type': 'application/json', 'x-paystack-signature': createHmac('sha512', TEST_PAYSTACK_KEY).update(raw).digest('hex') },
    })
  }

  const chargeSuccess = (reference: string) => {
    const t = paystack.transactions.get(reference)!
    return { event: 'charge.success', data: { reference, status: 'success', amount: t.amount, currency: t.currency, channel: t.channel, paid_at: t.paidAt?.toISOString(), metadata: t.metadata } }
  }

  async function invoice(amountMinor: number) {
    const bill = await admin.save('invoice.create', { studentId, lines: [{ description: 'Tuition', amountMinor }] })
    return bill.id as string
  }

  const balance = async (invoiceId: string) => (await admin.get(`/invoices/${invoiceId}`)).body.balanceMinor as number

  beforeAll(async () => {
    ctx = await setUp({ paystack: paystack.client, push: phones.push, accessCacheMs: 0 })
    school = await signUpSchool(ctx, 'Fee School')
    admin = as(ctx, school.token)
    accountant = as(ctx, (await addStaffLogin(ctx, school, 'accountant')).token)
    const classId = (await admin.post('/classes', { name: 'JHS 1', level: 'JHS' })).body.id
    studentId = (await admin.save('student.create', { name: 'Kofi Mensah', gender: 'male', dateOfBirth: '2013-03-14', classId })).id
  })

  it('needs an email for Paystack’s receipt: the payer’s, the parent’s, or the school’s', async () => {
    await admin.put('/payouts', { kind: 'bank', bankCode: '040100', accountNumber: '1234567890', accountName: 'Fee School' })
    const id = await invoice(10_000)
    const res = await accountant.post('/fees/checkout', { invoiceId: id })
    expect(res.status).toBe(400)
    expect(res.body.error.message).toMatch(/email/)
    // Undo: the payout test below starts from no account.
    await ctx.db.withBypass((tx) => tx.deleteFrom('schoolPayoutAccounts').where('schoolId', '=', school.id).execute())
    paystack.subaccounts.length = 0
    await ctx.db.withBypass((tx) => tx.updateTable('schools').set({ email: 'office@feeschool.example' }).where('id', '=', school.id).execute())
  })

  afterAll(async () => {
    await parent?.remove()
    await ctx?.close()
  })

  it('cannot take online payments until the school says where the money goes', async () => {
    const id = await invoice(50_000)
    const res = await accountant.post('/fees/checkout', { invoiceId: id })
    expect(res.status).toBe(503)
    expect(res.body.error.message).toMatch(/Settings/)
  })

  it('lets only an administrator set the payout account, creating a Paystack subaccount with the 1.5% share', async () => {
    expect((await admin.get('/payouts')).body).toMatchObject({ paymentsEnabled: true, account: null, pricing: { commissionPercent: 1.5 } })
    const providers = (await admin.get('/payouts/banks?kind=mobile_money')).body
    expect(providers.map((p: { name: string }) => p.name)).toContain('MTN Mobile Money')

    const details = { kind: 'mobile_money', bankCode: 'MTN', accountNumber: '0241234567', accountName: 'Fee School' }
    expect((await accountant.put('/payouts', details)).status).toBe(403)
    expect((await admin.put('/payouts', { ...details, bankCode: 'NOPE' })).status).toBe(400)

    const saved = await admin.put('/payouts', details)
    expect(saved.status).toBe(200)
    expect(saved.body).toMatchObject({ kind: 'mobile_money', bankName: 'MTN Mobile Money', accountNumber: '••••••4567', isActive: true })
    expect(paystack.subaccounts).toHaveLength(1)
    expect(paystack.subaccounts[0]).toMatchObject({ businessName: 'Fee School', bankCode: 'MTN', accountNumber: '0241234567', percentageCharge: 1.5 })

    // Changing it updates the same subaccount.
    await admin.put('/payouts', { ...details, accountNumber: '0249999999' })
    expect(paystack.subaccounts).toHaveLength(1)
    expect((await admin.get('/payouts')).body.account.accountNumber).toBe('••••••9999')
  })

  it('charges the parent the balance plus Paystack’s fee, split to the school with the platform’s share', async () => {
    const id = await invoice(100_000)
    const quote = await accountant.get('/fees/online-price?amountMinor=100000')
    expect(quote.body.chargedMinor).toBe(101_990)

    const res = await accountant.post('/fees/checkout', { invoiceId: id, email: 'parent@example.com' })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ amountMinor: 100_000, feeMinor: 1_990, chargedMinor: 101_990 })
    const sent = paystack.started.at(-1)!
    expect(sent).toMatchObject({
      email: 'parent@example.com', amountMinor: 101_990, currency: 'GHS', bearer: 'subaccount', transactionCharge: 1_500,
      subaccount: paystack.subaccounts[0].code, metadata: { purpose: 'school_fee', schoolId: school.id },
    })
    expect(sent.callbackUrl).toMatch(/\/v1\/fees\/return$/)

    // Not more than is owed.
    expect((await accountant.post('/fees/checkout', { invoiceId: id, amountMinor: 100_001 })).status).toBe(409)
  })

  it('records the payment once when Paystack confirms it, with a receipt, and stays pending until then', async () => {
    const id = await invoice(80_000)
    const { reference } = (await accountant.post('/fees/checkout', { invoiceId: id })).body
    // Still on Paystack's page: not paid, not given up on. Paystack's own word
    // lets the app tell a payer who left without paying once they are back.
    expect((await accountant.post(`/fees/checkouts/${reference}/check`)).body).toMatchObject({ status: 'pending', paystackStatus: 'abandoned' })

    paystack.pay(reference)
    expect((await webhook(chargeSuccess(reference))).statusCode).toBe(200)
    expect((await webhook(chargeSuccess(reference))).statusCode).toBe(200) // Paystack resends
    expect(await balance(id)).toBe(0)

    const detail = (await admin.get(`/invoices/${id}`)).body
    expect(detail.payments).toHaveLength(1)
    expect(detail.payments[0]).toMatchObject({ amountMinor: 80_000, method: 'mobile_money', status: 'success', paystackReference: reference })
    expect(detail.payments[0].receiptNo).toMatch(/^RCT-\d{6}$/)

    const check = await accountant.post(`/fees/checkouts/${reference}/check`)
    expect(check.body).toEqual({ status: 'success', receiptNo: detail.payments[0].receiptNo, paystackStatus: null, creditMinor: 0 })
  })

  it('keeps a payment that lands on a bill already paid as credit, and tells the school', async () => {
    const id = await invoice(50_000)
    const { reference } = (await accountant.post('/fees/checkout', { invoiceId: id })).body
    // While the parent is on Paystack's page, the bill is paid in cash at the office.
    await accountant.save('payment.record', { studentId, invoiceId: id, amountMinor: 50_000, method: 'cash' })

    paystack.pay(reference)
    await webhook(chargeSuccess(reference))
    expect(await balance(id)).toBe(0) // not pushed below zero
    const payment = (await admin.get(`/payments?studentId=${studentId}`)).body.find((p: { paystackReference: string | null }) => p.paystackReference === reference)
    expect(payment).toMatchObject({ invoiceId: null, amountMinor: 50_000, status: 'success' })

    expect((await accountant.post(`/fees/checkouts/${reference}/check`)).body).toMatchObject({ status: 'success', creditMinor: 50_000 })
    const notes = (await accountant.get('/notifications')).body
    expect(notes).toContainEqual(expect.objectContaining({ kind: 'credit', title: 'Credit to sort out', body: expect.stringContaining(payment.receiptNo) }))
  })

  it('records a payment that pays more than was left on the bill, and flags the difference', async () => {
    const id = await invoice(50_000)
    const { reference } = (await accountant.post('/fees/checkout', { invoiceId: id })).body
    // Part of it is paid in cash meanwhile.
    await accountant.save('payment.record', { studentId, invoiceId: id, amountMinor: 20_000, method: 'cash' })

    paystack.pay(reference)
    expect((await accountant.post(`/fees/checkouts/${reference}/check`)).body).toMatchObject({ status: 'success', creditMinor: 20_000 })
    expect(await balance(id)).toBe(-20_000)
    const notes = (await accountant.get('/notifications')).body
    expect(notes).toContainEqual(expect.objectContaining({ kind: 'credit', title: 'Bill overpaid', body: expect.stringContaining('GH₵ 200.00 more') }))
  })

  it('confirms from the page the parent returns to, and refuses a payment smaller than charged', async () => {
    const id = await invoice(20_000)
    const { reference } = (await accountant.post('/fees/checkout', { invoiceId: id })).body
    paystack.pay(reference, { channel: 'card' })
    const page = await ctx.app.inject({ method: 'GET', url: `/v1/fees/return?reference=${reference}` })
    expect(page.statusCode).toBe(200)
    expect(page.body).toMatch(/Payment received/)
    expect(await balance(id)).toBe(0)

    const short = await invoice(30_000)
    const second = (await accountant.post('/fees/checkout', { invoiceId: short })).body.reference
    paystack.pay(second, { amount: 100 })
    expect((await accountant.post(`/fees/checkouts/${second}/check`)).body.status).toBe('failed')
    expect(await balance(short)).toBe(30_000)
  })

  it('never refunds through Paystack, and doesn’t reverse an online payment: the school has the money', async () => {
    const id = await invoice(40_000)
    const { reference } = (await accountant.post('/fees/checkout', { invoiceId: id })).body
    paystack.pay(reference)
    await webhook(chargeSuccess(reference))
    const payment = (await admin.get(`/invoices/${id}`)).body.payments[0]
    expect((await admin.post(`/payments/${payment.id}/refund`, { reason: 'Paid twice' })).status).toBe(404)
    const reverse = await admin.post(`/payments/${payment.id}/reverse`, { reason: 'mistake' })
    expect(reverse).toMatchObject({ status: 409, body: { error: { message: expect.stringContaining('Give back') } } })
    expect(await balance(id)).toBe(0)

    // A refund started before that was so still settles when Paystack answers.
    await ctx.db.withBypass(async (tx) => {
      const { schoolId } = await tx.updateTable('payments').set({ status: 'reversed' }).where('id', '=', payment.id).returning('schoolId').executeTakeFirstOrThrow()
      await tx.insertInto('paymentRefunds').values({ schoolId, paymentId: payment.id, amountMinor: 40_000, reason: 'Paid twice', status: 'pending' }).execute()
    })
    expect(await balance(id)).toBe(40_000)
    await webhook({ event: 'refund.failed', data: { reference: `RF-${payment.id}`, status: 'failed' } })
    const row = await ctx.db.withBypass((tx) => tx.selectFrom('paymentRefunds').select('status').where('paymentId', '=', payment.id).executeTakeFirstOrThrow())
    expect(row.status).toBe('failed')
    expect(await balance(id)).toBe(0) // the school still has the money
  })

  it('reconciliation records a payment Paystack confirmed that we never heard about', async () => {
    const id = await invoice(60_000)
    const { reference } = (await accountant.post('/fees/checkout', { invoiceId: id })).body
    paystack.pay(reference) // no webhook, nobody checked
    expect(await balance(id)).toBe(60_000)
    parent = await addParentWithApp(ctx, admin, 'Adjoa Mensah')
    await admin.save('student.update', { id: studentId, changes: { parentId: parent.parentId } })
    phones.sent.length = 0

    const today = new Date().toISOString().slice(0, 10)
    const run = await accountant.post('/fees/reconciliation', { day: today })
    expect(run.status).toBe(200)
    expect(run.body.fixed).toBe(1)
    // The underpaid payment from earlier: Paystack has it, the school does not. A person decides.
    expect(run.body.problems).toHaveLength(1)
    expect(run.body.problems[0]).toMatchObject({ kind: 'not_recorded' })
    expect(run.body.matched).toBeGreaterThanOrEqual(3)
    expect(await balance(id)).toBe(0)

    // The parents' app said "if it goes through, you'll get a notification". Only for the payment just found.
    await expect.poll(() => phones.sent.length, { timeout: 15_000 }).toBe(1)
    expect(phones.sent[0].message.body).toMatch(/received GH₵ 600\.00 for Kofi Mensah \(receipt RCT-/)

    const history = (await accountant.get('/fees/reconciliation')).body
    expect(history[0]).toMatchObject({ day: today, fixed: 1 })
  })

  it('reconciliation asks about a payment refunded on Paystack’s own website, until it is recorded here', async () => {
    const id = await invoice(9_000)
    const { reference } = (await accountant.post('/fees/checkout', { invoiceId: id })).body
    const paid = paystack.pay(reference)
    const { receiptNo } = (await accountant.post(`/fees/checkouts/${reference}/check`)).body
    const today = new Date().toISOString().slice(0, 10)
    const about = async () => ((await accountant.post('/fees/reconciliation', { day: today })).body.problems as { kind: string; reference: string; detail: string }[]).filter((p) => p.reference === reference)
    expect(await about()).toEqual([])

    // Paystack calls the whole payment this after even a small refund (seen in test mode, 2026-12-23).
    paystack.transactions.set(reference, { ...paid, status: 'reversal-pending' })
    expect(await about()).toEqual([{ kind: 'refunded_on_paystack', reference, detail: expect.stringContaining(receiptNo) }])
    const payment = (await admin.get(`/invoices/${id}`)).body.payments[0]
    expect((await admin.post(`/payments/${payment.id}/give-back`, { id: randomUUID(), amountMinor: 1_000, method: 'other', reason: 'Refunded on Paystack' })).status).toBe(204)
    paystack.transactions.set(reference, { ...paid, status: 'reversed' })
    expect(await about()).toEqual([])
  })
})
