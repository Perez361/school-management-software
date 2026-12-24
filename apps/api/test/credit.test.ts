// Using a pupil's credit on another of their bills, and taking it off again
// (lib/credit.ts). The payment it came from and its receipt never change.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { addParentWithApp, addStaffLogin, as, fakePaystack, fakePush, hasDatabase, setUp, signUpSchool, type TestContext } from './helpers.js'

describe.skipIf(!hasDatabase)('using credit on a bill', () => {
  const paystack = fakePaystack()
  const phone = fakePush()
  let ctx: TestContext
  let admin: ReturnType<typeof as>
  let accountant: ReturnType<typeof as>
  let classId: string
  let term1: string
  let term2: string
  let family: Awaited<ReturnType<typeof addParentWithApp>>

  const pupil = async (name: string, more = {}) =>
    (await admin.save('student.create', { name, gender: 'female', dateOfBirth: '2013-03-14', classId, ...more })).id as string
  const bill = async (studentId: string, amountMinor: number, termId = term2) =>
    (await admin.save('invoice.create', { studentId, termId, lines: [{ description: 'Fees', amountMinor }] })) as { id: string; invoiceNo: string }
  const cash = async (studentId: string, amountMinor: number, invoiceId: string | null = null, paidAt?: string) =>
    (await admin.save('payment.record', { studentId, invoiceId, amountMinor, method: 'cash', ...(paidAt ? { paidAt } : {}) })) as { id: string; receiptNo: string }
  /** Pays a bill online while it is also paid at the office, so `over` is credit. */
  const paidOver = async (studentId: string, invoiceId: string, amountMinor: number, over: number) => {
    const { reference } = (await admin.post('/fees/checkout', { invoiceId, amountMinor })).body
    await cash(studentId, over, invoiceId)
    paystack.pay(reference)
    const { receiptNo, creditMinor } = (await admin.post(`/fees/checkouts/${reference}/check`)).body
    expect(creditMinor).toBe(over)
    return receiptNo as string
  }
  const use = (who: ReturnType<typeof as>, invoiceId: string, amountMinor: number, id = randomUUID()) => who.post(`/invoices/${invoiceId}/credit`, { id, amountMinor })
  const detail = async (invoiceId: string) => (await admin.get(`/invoices/${invoiceId}`)).body
  const collected = async (termId: string) => (await admin.get(`/fees/summary?termId=${termId}`)).body.collectedMinor as number

  beforeAll(async () => {
    ctx = await setUp({ paystack: paystack.client, push: phone.push, accessCacheMs: 0 })
    const school = await signUpSchool(ctx, 'Credit School')
    admin = as(ctx, school.token)
    accountant = as(ctx, (await addStaffLogin(ctx, school, 'accountant')).token)
    await ctx.db.withBypass((tx) => tx.updateTable('schools').set({ email: 'office@credit.example' }).where('id', '=', school.id).execute())
    await admin.put('/payouts', { kind: 'mobile_money', bankCode: 'MTN', accountNumber: '0241234567', accountName: 'Credit School' })
    const terms = (await admin.get('/academic-years')).body[0].terms as { id: string; sequence: number }[]
    term1 = terms.find((t) => t.sequence === 1)!.id
    term2 = terms.find((t) => t.sequence === 2)!.id
    classId = (await admin.post('/classes', { name: 'JHS 1', level: 'JHS' })).body.id
    family = await addParentWithApp(ctx, admin, 'Efua Mensah')
  })

  afterAll(async () => {
    await family?.remove()
    await ctx?.close()
  })

  it('pays another bill, in its own term, and leaves the payment and its receipt alone', async () => {
    const ama = await pupil('Ama', { parentId: family.parentId })
    const exam = await bill(ama, 10_000, term1)
    const tuition = await bill(ama, 10_000)
    const receiptNo = await paidOver(ama, exam.id, 10_000, 5_000)
    expect(await detail(tuition.id)).toMatchObject({ balanceMinor: 10_000, pupilCreditMinor: 5_000, credits: [] })
    const before = { term1: await collected(term1), term2: await collected(term2) }
    phone.sent.length = 0

    const answer = await use(accountant, tuition.id, 5_000)
    expect(answer).toMatchObject({ status: 200, body: { id: tuition.id, totalMinor: 10_000, paidMinor: 5_000, balanceMinor: 5_000 } })

    const paid = await detail(tuition.id)
    expect(paid).toMatchObject({ balanceMinor: 5_000, pupilCreditMinor: 0, payments: [], credits: [{ amountMinor: 5_000, receiptNo }] })
    const source = await detail(exam.id)
    expect(source).toMatchObject({ paidMinor: 10_000, balanceMinor: 0, credits: [] })
    expect(source.payments.find((p: { receiptNo: string }) => p.receiptNo === receiptNo))
      .toMatchObject({ amountMinor: 10_000, status: 'success', usedOn: [{ invoiceId: tuition.id, invoiceNo: tuition.invoiceNo, amountMinor: 5_000 }] })

    // Counted once: it moved from the first term's Collected to the second's.
    expect(await collected(term1)).toBe(before.term1 - 5_000)
    expect(await collected(term2)).toBe(before.term2 + 5_000)
    expect(((await admin.get('/notifications')).body as { kind: string }[]).filter((n) => n.kind === 'credit')).toEqual([])

    await vi.waitFor(() => expect(phone.sent.map((s) => s.message)).toEqual([expect.objectContaining({
      title: 'Credit used on a bill',
      body: `Credit School used GH₵ 50.00 of Ama’s credit on bill ${tuition.invoiceNo}. GH₵ 50.00 is still owed on it.`,
    })]))
    const log = await ctx.db.withBypass((tx) => tx.selectFrom('auditLog').select(['userId', 'data']).where('action', '=', 'credit.use').where('entityId', '=', tuition.id).execute())
    expect(log).toEqual([{ userId: expect.any(String), data: { amountMinor: 5_000, from: [expect.objectContaining({ receiptNo, amountMinor: 5_000 })] } }])
  })

  it('uses it once when the app asks again after a lost answer', async () => {
    const esi = await pupil('Esi')
    const fees = await bill(esi, 10_000)
    await cash(esi, 8_000)
    const id = randomUUID()
    expect((await use(admin, fees.id, 3_000, id)).body.balanceMinor).toBe(7_000)
    expect((await use(admin, fees.id, 3_000, id)).body.balanceMinor).toBe(7_000)
    expect((await detail(fees.id)).credits).toHaveLength(1)
    expect((await detail(fees.id)).pupilCreditMinor).toBe(5_000)
  })

  it('never uses more than there is or more than the bill needs, nor on a bill that needs nothing', async () => {
    const kofi = await pupil('Kofi')
    const [small, big, voided] = [await bill(kofi, 2_000), await bill(kofi, 50_000), await bill(kofi, 9_000)]
    await admin.post(`/invoices/${voided.id}/void`, { reason: 'Billed by mistake' })
    await cash(kofi, 6_000)
    const message = async (invoiceId: string, amountMinor: number) => {
      const { status, body } = await use(admin, invoiceId, amountMinor)
      expect(status).toBe(409)
      return body.error.message as string
    }
    expect(await message(small.id, 2_001)).toBe('This bill needs only GH₵ 20.00 more')
    expect(await message(big.id, 6_001)).toBe('This pupil has only GH₵ 60.00 of credit left')
    expect(await message(voided.id, 1_000)).toMatch(/voided/)
    expect((await use(admin, big.id, 6_000)).status).toBe(200)
    expect(await message(small.id, 1)).toBe('This pupil has no credit left')
    await cash(kofi, 2_000, small.id)
    expect(await message(small.id, 1)).toMatch(/Nothing is owed/)
    expect((await use(admin, big.id, 0)).status).toBe(400)
    expect((await use(admin, randomUUID(), 100)).status).toBe(404)
  })

  it('gives credit to only one of two people using it at the same moment', async () => {
    const yaw = await pupil('Yaw')
    const bills = [await bill(yaw, 5_000), await bill(yaw, 5_000)]
    await cash(yaw, 5_000)
    const answers = await Promise.all([use(admin, bills[0].id, 5_000), use(accountant, bills[1].id, 5_000)])
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
    const balances = await Promise.all(bills.map(async (b) => (await detail(b.id)).balanceMinor))
    expect(balances.sort()).toEqual([0, 5_000])
  })

  it('takes the oldest credit first, part by part, and gives each back to where it came from', async () => {
    const adwoa = await pupil('Adwoa')
    const fees = await bill(adwoa, 30_000)
    const newer = await cash(adwoa, 9_000, null, '2026-11-20T09:00:00Z')
    const older = await cash(adwoa, 4_000, null, '2026-10-02T09:00:00Z')
    await use(admin, fees.id, 10_000)
    const { credits, pupilCreditMinor } = await detail(fees.id)
    expect(pupilCreditMinor).toBe(3_000)
    expect(new Map(credits.map((c: { receiptNo: string; amountMinor: number }) => [c.receiptNo, c.amountMinor])))
      .toEqual(new Map([[older.receiptNo, 4_000], [newer.receiptNo, 6_000]]))

    const part = credits.find((c: { receiptNo: string }) => c.receiptNo === newer.receiptNo)
    expect((await accountant.post(`/credit-uses/${part.id}/take-back`, { reason: 'Wrong bill' })).body).toMatchObject({ id: fees.id, balanceMinor: 26_000 })
    expect(await detail(fees.id)).toMatchObject({ pupilCreditMinor: 9_000, credits: [{ receiptNo: older.receiptNo }] })
    // Only once, and with a reason.
    expect((await admin.post(`/credit-uses/${part.id}/take-back`, { reason: 'Wrong bill' })).status).toBe(404)
    expect((await admin.post(`/credit-uses/${credits[0].id}/take-back`, {})).status).toBe(400)
    const payments = (await admin.get(`/payments?studentId=${adwoa}`)).body as { id: string; amountMinor: number; usedOn: { amountMinor: number }[] }[]
    expect(payments.map((p) => [p.id, p.amountMinor, p.usedOn.map((u) => u.amountMinor)])).toEqual([[newer.id, 9_000, []], [older.id, 4_000, [4_000]]])
  })

  it('refuses to reverse such a payment, or to void a bill with credit on it', async () => {
    const kwesi = await pupil('Kwesi')
    const fees = await bill(kwesi, 10_000)
    const payment = await cash(kwesi, 5_000)
    await use(admin, fees.id, 2_000)
    expect((await admin.post(`/payments/${payment.id}/reverse`, { reason: 'Entered twice' })).body.error.message).toMatch(/GH₵ 20\.00 of this payment was used as credit on INV-/)
    expect((await admin.post(`/invoices/${fees.id}/void`, { reason: 'Billed by mistake' })).body.error.message).toMatch(/Credit was used on this invoice/)
    const [credit] = (await detail(fees.id)).credits
    await admin.post(`/credit-uses/${credit.id}/take-back`, { reason: 'Wrong bill' })
    expect((await admin.post(`/payments/${payment.id}/reverse`, { reason: 'Entered twice' })).status).toBe(200)
    expect((await admin.post(`/invoices/${fees.id}/void`, { reason: 'Billed by mistake' })).status).toBe(200)
  })

  it('is for the people who handle the school’s own billing', async () => {
    const afia = await pupil('Afia')
    const fees = await bill(afia, 5_000)
    await cash(afia, 5_000)
    const other = await signUpSchool(ctx, 'Other School')
    const teacher = as(ctx, (await addStaffLogin(ctx, other, 'teacher')).token)
    expect((await use(teacher, fees.id, 1_000)).status).toBe(403)
    expect((await use(as(ctx, other.token), fees.id, 1_000)).status).toBe(404)
    await use(admin, fees.id, 1_000)
    const [credit] = (await detail(fees.id)).credits
    expect((await as(ctx, other.token).post(`/credit-uses/${credit.id}/take-back`, { reason: 'Not theirs' })).status).toBe(404)
    expect((await detail(fees.id)).credits).toHaveLength(1)
  })
})
