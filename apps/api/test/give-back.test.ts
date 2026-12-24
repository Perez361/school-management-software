// The school giving a parent money back itself, and recording it (lib/give-back.ts).
// The payment and its receipt never change; what went back no longer counts as paid.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addStaffLogin, as, fakePaystack, hasDatabase, setUp, signUpSchool, type TestContext } from './helpers.js'

describe.skipIf(!hasDatabase)('giving money back', () => {
  const paystack = fakePaystack()
  const today = new Date().toISOString().slice(0, 10)
  let ctx: TestContext
  let admin: ReturnType<typeof as>
  let accountant: ReturnType<typeof as>
  let classId: string

  const pupil = async (name: string) => (await admin.save('student.create', { name, gender: 'female', dateOfBirth: '2013-03-14', classId })).id as string
  const bill = async (studentId: string, amountMinor: number) =>
    (await admin.save('invoice.create', { studentId, lines: [{ description: 'Fees', amountMinor }] })) as { id: string; invoiceNo: string }
  const cash = async (studentId: string, amountMinor: number, invoiceId: string | null = null, paidAt?: string) =>
    (await admin.save('payment.record', { studentId, invoiceId, amountMinor, method: 'cash', ...(paidAt ? { paidAt } : {}) })) as { id: string; receiptNo: string }
  const giveBack = (who: ReturnType<typeof as>, paymentId: string, amountMinor: number, more = {}) =>
    who.post(`/payments/${paymentId}/give-back`, { id: randomUUID(), amountMinor, method: 'cash', reason: 'Paid twice', ...more })
  const detail = async (invoiceId: string) => (await admin.get(`/invoices/${invoiceId}`)).body
  const useCredit = (invoiceId: string, amountMinor: number) => admin.post(`/invoices/${invoiceId}/credit`, { id: randomUUID(), amountMinor })
  const refusal = async (answer: Promise<{ status: number; body: { error: { message: string } } }>, status = 409) => {
    const { status: got, body } = await answer
    expect(got).toBe(status)
    return body.error.message
  }

  beforeAll(async () => {
    ctx = await setUp({ paystack: paystack.client, accessCacheMs: 0 })
    const school = await signUpSchool(ctx, 'Giving School')
    admin = as(ctx, school.token)
    accountant = as(ctx, (await addStaffLogin(ctx, school, 'accountant')).token)
    await ctx.db.withBypass((tx) => tx.updateTable('schools').set({ email: 'office@giving.example' }).where('id', '=', school.id).execute())
    await admin.put('/payouts', { kind: 'mobile_money', bankCode: 'MTN', accountNumber: '0241234567', accountName: 'Giving School' })
    classId = (await admin.post('/classes', { name: 'JHS 1', level: 'JHS' })).body.id
  })
  afterAll(async () => { await ctx?.close() })

  it('gives back the credit from an online payment: its bill stays paid, and the term collected less', async () => {
    const ama = await pupil('Ama')
    const exam = await bill(ama, 10_000)
    const { reference } = (await admin.post('/fees/checkout', { invoiceId: exam.id })).body
    await cash(ama, 5_000, exam.id) // at the office, while the parent is on Paystack's page
    paystack.pay(reference)
    await admin.post(`/fees/checkouts/${reference}/check`)
    const online = (await detail(exam.id)).payments.find((p: { paystackReference: string | null }) => p.paystackReference)
    const collected = async () => (await admin.get('/fees/summary')).body.collectedMinor as number
    const before = await collected()
    expect(await detail(exam.id)).toMatchObject({ balanceMinor: -5_000, pupilCreditMinor: 5_000 })

    expect((await giveBack(admin, online.id, 5_000, { method: 'mobile_money' })).status).toBe(204)

    const after = await detail(exam.id)
    expect(after).toMatchObject({ paidMinor: 10_000, balanceMinor: 0, pupilCreditMinor: 0 })
    expect(after.payments.find((p: { id: string }) => p.id === online.id)).toMatchObject({
      amountMinor: 10_000, status: 'success', receiptNo: online.receiptNo,
      givenBack: [{ id: expect.any(String), amountMinor: 5_000, method: 'mobile_money', givenOn: today, reason: 'Paid twice' }],
    })
    expect(await collected()).toBe(before - 5_000)
    expect(((await admin.get('/notifications')).body as { kind: string; refId: string }[]).filter((n) => n.kind === 'credit' && n.refId === ama)).toEqual([])
    const log = await ctx.db.withBypass((tx) => tx.selectFrom('auditLog').select(['userId', 'data']).where('action', '=', 'payment.give_back').where('entityId', '=', online.id).execute())
    expect(log).toEqual([{ userId: expect.any(String), data: { amountMinor: 5_000, method: 'mobile_money', givenOn: today, reason: 'Paid twice' } }])
  })

  it('gives back credit from cash on no bill, part by part, and never more than there is', async () => {
    const kofi = await pupil('Kofi')
    const loose = await cash(kofi, 8_000)
    expect((await giveBack(admin, loose.id, 3_000)).status).toBe(204)
    const credit = async () => ((await admin.get('/notifications')).body as { kind: string; refId: string; body: string }[]).find((n) => n.kind === 'credit' && n.refId === kofi)?.body
    expect(await credit()).toContain('GH₵ 50.00 for Kofi is not on any bill')
    expect(await refusal(giveBack(admin, loose.id, 5_001))).toBe('Only GH₵ 50.00 of this payment is left to give back')
    expect((await giveBack(admin, loose.id, 5_000)).status).toBe(204)
    expect(await credit()).toBeUndefined()
    expect(await refusal(giveBack(admin, loose.id, 1))).toBe('All of this payment was given back already')
  })

  it('gives back a whole payment: its bill is owed again, and can then be voided', async () => {
    const esi = await pupil('Esi')
    const fees = await bill(esi, 6_000)
    const paid = await cash(esi, 6_000, fees.id)
    expect((await admin.post(`/invoices/${fees.id}/void`, { reason: 'Left the school' })).status).toBe(409)
    expect((await giveBack(admin, paid.id, 6_000, { reason: 'Left the school' })).status).toBe(204)
    const owed = await detail(fees.id)
    expect(owed).toMatchObject({ paidMinor: 0, balanceMinor: 6_000 })
    expect((await admin.post(`/invoices/${fees.id}/void`, { reason: 'Left the school' })).status).toBe(200)
    // The record can't be undone any more: the money would be on no bill at all.
    expect(await refusal(admin.post(`/give-backs/${owed.payments[0].givenBack[0].id}/undo`, { reason: 'Wrong pupil' }))).toMatch(/was cancelled after this/)
  })

  it('records it once when the app asks again after a lost answer', async () => {
    const yaw = await pupil('Yaw')
    const loose = await cash(yaw, 8_000)
    const id = randomUUID()
    expect((await giveBack(admin, loose.id, 3_000, { id })).status).toBe(204)
    expect((await giveBack(admin, loose.id, 3_000, { id })).status).toBe(204)
    const [payment] = (await admin.get(`/payments?studentId=${yaw}`)).body
    expect(payment.givenBack).toHaveLength(1)
  })

  it('lets a record made by mistake be undone, once, with a reason', async () => {
    const adwoa = await pupil('Adwoa')
    const fees = await bill(adwoa, 6_000)
    const paid = await cash(adwoa, 6_000, fees.id)
    await giveBack(admin, paid.id, 2_000)
    const [{ givenBack: [record] }] = (await detail(fees.id)).payments
    expect((await admin.post(`/give-backs/${record.id}/undo`, {})).status).toBe(400)
    expect((await admin.post(`/give-backs/${record.id}/undo`, { reason: 'Wrong pupil' })).status).toBe(204)
    expect(await detail(fees.id)).toMatchObject({ balanceMinor: 0, payments: [{ givenBack: [] }] })
    expect((await admin.post(`/give-backs/${record.id}/undo`, { reason: 'Wrong pupil' })).status).toBe(404)
  })

  it('keeps out of the way of credit that is paying another bill, and of reversing', async () => {
    const akua = await pupil('Akua')
    const fees = await bill(akua, 5_000)
    const loose = await cash(akua, 9_000)
    await useCredit(fees.id, 4_000)
    expect(await refusal(giveBack(admin, loose.id, 9_000))).toBe(`Only GH₵ 50.00 of this payment can be given back: GH₵ 40.00 of it was used as credit on ${fees.invoiceNo}. Take it off there first.`)
    expect((await giveBack(admin, loose.id, 5_000)).status).toBe(204)
    expect((await useCredit(fees.id, 1_000)).body.error.message).toBe('This pupil has no credit left')
    const [credit] = (await detail(fees.id)).credits
    await admin.post(`/credit-uses/${credit.id}/take-back`, { reason: 'Wrong bill' })
    expect(await refusal(admin.post(`/payments/${loose.id}/reverse`, { reason: 'Entered twice' }))).toBe('GH₵ 50.00 of this payment was given back. Undo that first.')
  })

  it('never gives back and uses the same credit at the same moment', async () => {
    const abena = await pupil('Abena')
    const fees = await bill(abena, 5_000)
    const paid = await cash(abena, 5_000)
    const answers = await Promise.all([giveBack(admin, paid.id, 5_000), useCredit(fees.id, 5_000)])
    expect(answers.map((a) => a.status < 300).sort()).toEqual([false, true])
    expect((await detail(fees.id)).balanceMinor).toBe(answers[1].status === 200 ? 0 : 5_000)
  })

  it('settles a possible duplicate when the second payment was given back', async () => {
    const efua = await pupil('Efua')
    const first = await cash(efua, 7_000)
    const op = { opId: randomUUID(), type: 'payment.record', payload: { id: randomUUID(), studentId: efua, amountMinor: 7_000, method: 'cash' } }
    expect((await admin.post('/sync/push', { operations: [op] })).body.results[0].status).toBe('applied')
    const waiting = async () => ((await admin.get('/payments/duplicates')).body as { studentId: string }[]).filter((d) => d.studentId === efua)
    expect(await waiting()).toHaveLength(1)
    expect((await giveBack(admin, first.id, 7_000)).status).toBe(204)
    expect(await waiting()).toEqual([])
  })

  it('checks the day, and is for the school’s own administrators', async () => {
    const afia = await pupil('Afia')
    const paid = await cash(afia, 5_000, null, '2026-11-10T09:00:00Z')
    expect(await refusal(giveBack(admin, paid.id, 1_000, { givenOn: '2026-11-09' }), 400)).toMatch(/before it was paid/)
    expect(await refusal(giveBack(admin, paid.id, 1_000, { givenOn: '2099-01-01' }), 400)).toMatch(/not happened yet/)
    expect((await giveBack(accountant, paid.id, 1_000)).status).toBe(403)
    const other = as(ctx, (await signUpSchool(ctx, 'Other School')).token)
    expect((await giveBack(other, paid.id, 1_000)).status).toBe(404)
    expect((await giveBack(admin, paid.id, 1_000, { givenOn: '2026-11-20' })).status).toBe(204)
    const [{ givenBack: [record] }] = (await admin.get(`/payments?studentId=${afia}`)).body
    expect(record.givenOn).toBe('2026-11-20')
    expect((await accountant.post(`/give-backs/${record.id}/undo`, { reason: 'Not theirs' })).status).toBe(403)
    expect((await other.post(`/give-backs/${record.id}/undo`, { reason: 'Not theirs' })).status).toBe(404)
  })
})
