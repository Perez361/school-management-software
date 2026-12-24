// The same money entered twice, by two people or on two computers: asked about
// at the form, and listed to be settled when it arrives from one that waited.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addStaffLogin, as, hasDatabase, refused, setUp, signUpSchool, type TestContext, type TestSchool } from './helpers.js'

describe.skipIf(!hasDatabase)('possible duplicate payments', () => {
  let ctx: TestContext
  let school: TestSchool
  let admin: ReturnType<typeof as>
  let accountant: ReturnType<typeof as>
  let teacher: ReturnType<typeof as>
  let classId: string

  beforeAll(async () => {
    ctx = await setUp()
    school = await signUpSchool(ctx)
    admin = as(ctx, school.token)
    accountant = as(ctx, (await addStaffLogin(ctx, school, 'accountant')).token)
    teacher = as(ctx, (await addStaffLogin(ctx, school, 'teacher')).token)
    classId = (await admin.post('/classes', { name: 'JHS 1', level: 'jhs' })).body.id
  })
  afterAll(async () => ctx?.close())

  const pupil = async (name: string) =>
    (await admin.save('student.create', { name, gender: 'female', dateOfBirth: '2013-01-01', classId })).id as string
  const bill = async (studentId: string, amountMinor: number) =>
    (await admin.save('invoice.create', { studentId, lines: [{ description: 'Tuition', amountMinor }] })).id as string
  /** A payment that waited on a computer. */
  const arrives = async (who: typeof admin, payload: object, type = 'payment.record') =>
    (await who.post('/sync/push', { operations: [{ opId: randomUUID(), type, payload: { id: randomUUID(), method: 'cash', ...payload } }] })).body.results[0]
  const unsettled = async (studentId: string) =>
    ((await admin.get('/payments/duplicates')).body as { studentId: string }[]).filter((d) => d.studentId === studentId)
  const audited = (action: string, entityId: string) => ctx.db.withBypass((tx) =>
    tx.selectFrom('auditLog').select('data').where('action', '=', action).where('entityId', '=', entityId).executeTakeFirst())

  it('asks whoever is at the form, and records it when they say it is different money', async () => {
    const studentId = await pupil('Ama Twice')
    const cash = { studentId, amountMinor: 20_000, method: 'cash' }
    const first = await admin.save('payment.record', cash)

    // Entered again by someone else, under another method.
    const asked = await accountant.trySave('payment.record', { ...cash, method: 'mobile_money' })
    expect(asked).toMatchObject({
      ...refused('conflict'),
      error: { details: { possibleDuplicate: { id: first.id, receiptNo: first.receiptNo, recordedBy: 'Ama Admin', method: 'cash', online: false } } },
    })
    expect((await admin.get(`/payments?studentId=${studentId}`)).body).toHaveLength(1)

    const second = await accountant.save('payment.record', { ...cash, notDuplicateOf: [first.id] })
    expect(await audited('payment.create', second.id)).toMatchObject({ data: { notDuplicateOf: [first.id] } })
    // The answer was about the first one only.
    expect(await admin.trySave('payment.record', { ...cash, notDuplicateOf: [first.id] }))
      .toMatchObject({ error: { details: { possibleDuplicate: { id: second.id } } } })
    expect(await unsettled(studentId)).toEqual([])
  })

  it('does not ask about another amount, another day, another pupil or a reversed payment', async () => {
    const [studentId, other] = [await pupil('Kofi Once'), await pupil('Esi Other')]
    const cash = { studentId, amountMinor: 500, method: 'cash' }
    const wrong = await admin.save('payment.record', { ...cash, paidAt: '2026-09-08T00:00:00Z' })
    await admin.save('payment.record', { ...cash, amountMinor: 501, paidAt: '2026-09-08T08:00:00Z' })
    await admin.save('payment.record', { ...cash, paidAt: '2026-09-07T23:59:59Z' })
    await admin.save('payment.record', { ...cash, paidAt: '2026-09-09T00:00:00Z' })
    await admin.save('payment.record', { ...cash, studentId: other, paidAt: '2026-09-08T08:00:00Z' })
    expect(await admin.trySave('payment.record', { ...cash, paidAt: '2026-09-08T23:59:59Z' })).toMatchObject(refused('conflict'))
    await admin.post(`/payments/${wrong.id}/reverse`, { reason: 'Wrong pupil' })
    await admin.save('payment.record', { ...cash, paidAt: '2026-09-08T23:59:59Z' })
  })

  it('knows a payment already made online', async () => {
    const studentId = await pupil('Yaw Online')
    await ctx.db.withBypass((tx) => tx.insertInto('payments').values({
      schoolId: school.id, studentId, amountMinor: 30_000, method: 'mobile_money', status: 'success', receiptNo: 'RCT-ONLINE', paystackReference: `T${randomUUID()}`,
    }).execute())
    expect(await accountant.trySave('payment.record', { studentId, amountMinor: 30_000, method: 'mobile_money' }))
      .toMatchObject({ error: { details: { possibleDuplicate: { receiptNo: 'RCT-ONLINE', online: true, recordedBy: null } } } })
  })

  it('catches two people saving at the same moment', async () => {
    const studentId = await pupil('Adwoa Same Moment')
    const answers = await Promise.all([admin, accountant].map((who) => who.trySave('payment.record', { studentId, amountMinor: 700, method: 'cash' })))
    expect(answers.map((a) => a.status).sort()).toEqual(['applied', 'rejected'])
  })

  it('saves one that waited, and lists it until someone says it is a different payment', async () => {
    const studentId = await pupil('Akua Waited')
    const invoiceId = await bill(studentId, 100_000)
    const first = await admin.save('payment.record', { studentId, invoiceId, amountMinor: 40_000, method: 'cash' })
    const late = await arrives(accountant, { studentId, invoiceId, amountMinor: 40_000 })
    expect(late).toMatchObject({ status: 'applied', result: { isProvisional: true } })

    expect(await unsettled(studentId)).toEqual([expect.objectContaining({
      studentName: 'Akua Waited',
      payment: expect.objectContaining({ id: late.result.id, recordedBy: 'accountant One' }),
      other: expect.objectContaining({ id: first.id, recordedBy: 'Ama Admin', invoiceId }),
    })])
    const told = async (who: typeof admin) => ((await who.get('/notifications')).body as { id: string }[]).some((n) => n.id === `duplicate_${late.result.id}`)
    expect([await told(admin), await told(accountant), await told(teacher)]).toEqual([true, true, false])
    expect((await teacher.get('/payments/duplicates')).status).toBe(403)
    expect((await teacher.post(`/payments/${late.result.id}/not-duplicate`)).status).toBe(403)

    // Not another school's to see or settle.
    const stranger = as(ctx, (await signUpSchool(ctx, 'Other School')).token)
    expect((await stranger.get('/payments/duplicates')).body).toEqual([])
    expect((await stranger.post(`/payments/${late.result.id}/not-duplicate`)).status).toBe(404)

    expect((await accountant.post(`/payments/${late.result.id}/not-duplicate`)).status).toBe(204)
    expect(await unsettled(studentId)).toEqual([])
    expect(await told(admin)).toBe(false)
    expect(await audited('payment.not_duplicate', late.result.id)).toMatchObject({ data: { of: first.id } })
    expect((await accountant.post(`/payments/${late.result.id}/not-duplicate`)).status).toBe(404)
    // Both still count.
    expect((await admin.get(`/invoices/${invoiceId}`)).body.paidMinor).toBe(80_000)
  })

  it('is settled by reversing either of the two', async () => {
    for (const which of ['first', 'late'] as const) {
      const studentId = await pupil(`Reverse ${which}`)
      const first = await admin.save('payment.record', { studentId, amountMinor: 900, method: 'cash' })
      const late = (await arrives(accountant, { studentId, amountMinor: 900 })).result
      expect(await unsettled(studentId)).toHaveLength(1)
      await admin.post(`/payments/${{ first, late }[which].id}/reverse`, { reason: 'Entered twice' })
      expect(await unsettled(studentId)).toEqual([])
    }
  })

  it('does not list one the person already said is different, before it was sent', async () => {
    const studentId = await pupil('Abena Asked Offline')
    const first = await admin.save('payment.record', { studentId, amountMinor: 900, method: 'cash' })
    expect(await arrives(accountant, { studentId, amountMinor: 900, notDuplicateOf: [first.id] })).toMatchObject({ status: 'applied' })
    expect(await unsettled(studentId)).toEqual([])
  })

  it('says so when the bill is full because the same money is already on it', async () => {
    const studentId = await pupil('Efua Full')
    const invoiceId = await bill(studentId, 50_000)
    const cash = { studentId, invoiceId, amountMinor: 50_000 }
    const first = await admin.save('payment.record', { ...cash, method: 'cash' })
    const full = { status: 'rejected', error: { message: expect.stringMatching(/more than the balance/), details: { balanceMinor: 0, possibleDuplicate: { id: first.id } } } }
    expect(await admin.trySave('payment.record', { ...cash, method: 'cash' })).toMatchObject(full)
    expect(await arrives(accountant, cash)).toMatchObject(full)

    const refusedOpId = randomUUID()
    expect(await accountant.trySave('payment.alreadyRecorded', { paymentId: first.id, amountMinor: 50_000, refusedOpId })).toMatchObject({ status: 'applied' })
    expect(await audited('payment.already_recorded', first.id)).toMatchObject({ data: { amountMinor: 50_000, refusedOpId } })
    expect(await accountant.trySave('payment.alreadyRecorded', { paymentId: randomUUID(), amountMinor: 1 })).toMatchObject(refused('not_found'))
    expect(await teacher.trySave('payment.alreadyRecorded', { paymentId: first.id, amountMinor: 1 })).toMatchObject(refused('forbidden'))
  })
})
