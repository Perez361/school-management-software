// What a pupil owes, the same on every screen (@sms/shared/fees): money paid
// over one bill is credit and never lowers what is owed on another.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { as, fakePaystack, hasDatabase, setUp, signUpSchool, type TestContext } from './helpers.js'

describe.skipIf(!hasDatabase)('what pupils owe', () => {
  const paystack = fakePaystack()
  let ctx: TestContext
  let admin: ReturnType<typeof as>
  let terms: { id: string; sequence: number }[]
  let term2: string
  const classes: Record<string, string> = {}
  const pupils: Record<string, string> = {}
  let examBill: string

  const bill = async (pupil: string, description: string, amountMinor: number, termId?: string) =>
    (await admin.save('invoice.create', { studentId: pupils[pupil], ...(termId ? { termId } : {}), lines: [{ description, amountMinor }] })).id as string
  const cash = (pupil: string, invoiceId: string, amountMinor: number) =>
    admin.save('payment.record', { studentId: pupils[pupil], invoiceId, amountMinor, method: 'cash' })
  const notes = async () => (await admin.get('/notifications')).body as { kind: string; title: string; body: string; refId: string }[]

  beforeAll(async () => {
    ctx = await setUp({ paystack: paystack.client, accessCacheMs: 0 })
    const school = await signUpSchool(ctx, 'Owing School')
    admin = as(ctx, school.token)
    await ctx.db.withBypass((tx) => tx.updateTable('schools').set({ email: 'office@owing.example' }).where('id', '=', school.id).execute())
    await admin.put('/payouts', { kind: 'mobile_money', bankCode: 'MTN', accountNumber: '0241234567', accountName: 'Owing School' })
    terms = (await admin.get('/academic-years')).body[0].terms
    const term = (sequence: number) => terms.find((t) => t.sequence === sequence)!.id
    term2 = term(2)
    expect((await admin.patch(`/terms/${term2}`, { isCurrent: true })).status).toBe(200)

    for (const name of ['JHS 1', 'JHS 2']) classes[name] = (await admin.post('/classes', { name, level: 'JHS' })).body.id
    for (const [name, className] of [['Ama', 'JHS 1'], ['Kofi', 'JHS 1'], ['Yaw', 'JHS 2'], ['Esi', 'JHS 2']]) {
      pupils[name] = (await admin.save('student.create', { name, gender: 'female', dateOfBirth: '2013-03-14', classId: classes[className] })).id
    }

    // Ama: Tuition 500 with 400 paid, an exam fee of 100 with 150 paid, and 300 left from last term.
    await cash('Ama', await bill('Ama', 'Tuition', 50_000), 40_000)
    examBill = await bill('Ama', 'Exam fee', 10_000)
    const { reference } = (await admin.post('/fees/checkout', { invoiceId: examBill })).body
    await cash('Ama', examBill, 5_000) // at the office, while the parent is on Paystack's page
    paystack.pay(reference)
    expect((await admin.post(`/fees/checkouts/${reference}/check`)).body).toMatchObject({ status: 'success', creditMinor: 5_000 })
    await bill('Ama', 'Tuition', 30_000, term(1))
    // Kofi owes from last term only. Esi's bill for next term is not an earlier one.
    await bill('Kofi', 'Tuition', 20_000, term(1))
    await bill('Esi', 'Books', 7_000, term(3))
    // Yaw left without paying.
    await bill('Yaw', 'Tuition', 15_000)
    await admin.save('student.update', { id: pupils.Yaw, changes: { status: 'withdrawn' } })
  })

  afterAll(async () => { await ctx?.close() })

  it('gives the dashboard and the fee summary the same figures, credit apart from what is owed', async () => {
    const jhs1 = { totalMinor: 60_000, collectedMinor: 55_000, outstandingMinor: 10_000, overpaidMinor: 5_000, invoiceCount: 2 }
    // Pupils who left still count.
    const school = { totalMinor: 75_000, collectedMinor: 55_000, outstandingMinor: 25_000, overpaidMinor: 5_000 }
    expect((await admin.get('/fees/summary')).body).toEqual({ termId: term2, ...school, invoiceCount: 3 })
    expect((await admin.get(`/fees/summary?classId=${classes['JHS 1']}`)).body).toEqual({ termId: term2, ...jhs1 })
    const dashboard = (await admin.get('/dashboard')).body
    expect(dashboard.fees).toEqual(school)
    expect(dashboard.feesByClass.map((c: { className: string }) => c.className)).toEqual(['JHS 1', 'JHS 2'])
    expect(dashboard.feesByClass[0]).toMatchObject(jhs1)
  })

  it('has a zero summary for a term with no bills yet', async () => {
    const empty = classes['JHS 2']
    expect((await admin.get(`/fees/summary?classId=${empty}&termId=${terms.find((t) => t.sequence === 1)!.id}`)).body)
      .toMatchObject({ totalMinor: 0, collectedMinor: 0, outstandingMinor: 0, overpaidMinor: 0, invoiceCount: 0 })
  })

  it('tells the school what each pupil owes over every term, and how much is from earlier ones', async () => {
    const owing = (await notes()).filter((n) => n.kind === 'fee_owed').map((n) => n.body)
    expect(owing).toEqual([
      'Ama owes GH₵ 400.00 (GH₵ 300.00 of it from earlier terms)',
      'Kofi owes GH₵ 200.00 from earlier terms',
      'Yaw (left) owes GH₵ 150.00',
      'Esi owes GH₵ 70.00',
    ])
  })

  it('lists the credit, leading to the pupil, where it can be used or given back', async () => {
    const credit = (await notes()).filter((n) => n.kind === 'credit')
    expect(credit).toHaveLength(1)
    expect(credit[0]).toMatchObject({ title: 'Bill overpaid', refId: pupils.Ama, body: expect.stringContaining('GH₵ 50.00 more than it needed') })
    expect(credit[0].body).toMatch(/kept as credit until you use it on another bill or give it back\.$/)
  })

  it('puts the term’s bills and the older debt on the report card', async () => {
    const billing = async (pupil: string, termId: string) => (await admin.get(`/students/${pupils[pupil]}/report-card?termId=${termId}`)).body.billing
    expect(await billing('Ama', term2)).toEqual({ totalMinor: 60_000, paidMinor: 55_000, owedMinor: 10_000, overpaidMinor: 5_000, earlierOwedMinor: 30_000 })
    // Last term's card doesn't count this term's bills.
    expect(await billing('Ama', terms.find((t) => t.sequence === 1)!.id)).toEqual({ totalMinor: 30_000, paidMinor: 0, owedMinor: 30_000, overpaidMinor: 0, earlierOwedMinor: 0 })
    expect(await billing('Kofi', term2)).toMatchObject({ totalMinor: 0, owedMinor: 0, earlierOwedMinor: 20_000 })
    expect(await billing('Esi', term2)).toMatchObject({ totalMinor: 0, owedMinor: 0, earlierOwedMinor: 0 })
  })

  it('takes nothing more on a bill that was paid over', async () => {
    expect(await admin.trySave('payment.record', { studentId: pupils.Ama, invoiceId: examBill, amountMinor: 1_000, method: 'cash' }))
      .toMatchObject({ status: 'rejected', error: { code: 'conflict', details: { balanceMinor: 0 } } })
    expect((await admin.post('/fees/checkout', { invoiceId: examBill })).body.error.message).toMatch(/already paid/)
  })
})
