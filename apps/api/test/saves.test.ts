// Every save goes through POST /v1/sync/push, whether someone is still at the
// form (atForm) or the change waited on the computer. See docs/adr/0001.
// Offline-only behaviour is in sync.test.ts.
import { randomUUID } from 'node:crypto'
import type { Database } from '@sms/db'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { addParentWithApp, addStaffLogin, as, fakePush, hasDatabase, setUp, signUpSchool, type TestContext } from './helpers.js'

type Api = ReturnType<typeof as>
interface Op { opId: string; type: string; payload: unknown; madeAt: string; atForm?: boolean }

const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString()
const op = (type: string, payload: unknown, more: Partial<Op> = {}): Op =>
  ({ opId: randomUUID(), type, payload, madeAt: new Date().toISOString(), ...more })

describe.skipIf(!hasDatabase)('saves', () => {
  let ctx: TestContext
  let schoolId: string
  let admin: Api
  let teacher: Api
  let classA: string
  let classB: string
  let math: string
  let parent: Awaited<ReturnType<typeof addParentWithApp>> | undefined
  const phones = fakePush()
  /** How many more school transactions work before the database "goes down". */
  let healthyFor = Infinity

  const send = (api: Api, ...operations: Op[]) => api.post('/sync/push', { operations })
  const one = async (api: Api, operation: Op) => (await send(api, operation)).body.results[0]
  const pupil = async (name: string, more: object = {}) =>
    (await admin.save('student.create', { name, gender: 'female', dateOfBirth: '2013-01-01', classId: classA, ...more })).id as string
  const bill = async (studentId: string, amountMinor: number) =>
    (await admin.save('invoice.create', { studentId, lines: [{ description: 'Tuition', amountMinor }] })).id as string
  const paymentsOf = async (studentId: string) => (await admin.get(`/payments?studentId=${studentId}`)).body as { receiptNo: string; isProvisional: boolean }[]
  const register = async (classId: string, date: string) => Object.fromEntries(
    ((await admin.get(`/attendance?classId=${classId}&date=${date}`)).body as { studentId: string; status: string }[]).map((r) => [r.studentId, r.status]))
  const keptOutcome = (opId: string) => ctx.db.withBypass((tx) =>
    tx.selectFrom('syncOperations').select('status').where('opId', '=', opId).executeTakeFirst())

  beforeAll(async () => {
    ctx = await setUp({
      push: phones.push,
      wrapDb: (db): Database => ({
        ...db,
        withSchool: (id, fn) => (healthyFor-- > 0 ? db.withSchool(id, fn) : Promise.reject(new Error('Connection terminated unexpectedly'))),
      }),
    })
    const school = await signUpSchool(ctx, 'Saves School')
    schoolId = school.id
    admin = as(ctx, school.token)
    teacher = as(ctx, (await addStaffLogin(ctx, school, 'teacher')).token)
    classA = (await admin.post('/classes', { name: 'Basic 7', level: 'JHS 1' })).body.id
    classB = (await admin.post('/classes', { name: 'Basic 8', level: 'JHS 2' })).body.id
    math = (await admin.get('/subjects')).body.find((s: { code: string }) => s.code === 'MATH').id

    parent = await addParentWithApp(ctx, admin, 'Akosua Saves')
  })
  beforeEach(() => { healthyFor = Infinity; phones.sent.length = 0 })
  afterAll(async () => {
    healthyFor = Infinity
    await parent?.remove()
    await ctx?.close()
  })

  describe('while someone is at the form', () => {
    it('records a payment once, with a real receipt, however often it is sent', async () => {
      const studentId = await pupil('Ama Once')
      const invoiceId = await bill(studentId, 50_000)
      const payment = op('payment.record', { id: randomUUID(), studentId, invoiceId, amountMinor: 20_000, method: 'cash' }, { atForm: true })

      const first = await one(admin, payment)
      expect(first).toMatchObject({ status: 'applied', result: { receiptNo: expect.stringMatching(/^RCT-/), isProvisional: false } })
      // The answer was lost, so the computer sends the same change again, now from its waiting list.
      const again = await one(admin, { ...payment, atForm: false })
      expect(again).toMatchObject({ status: 'applied', replayed: true, result: { receiptNo: first.result.receiptNo } })
      expect(await paymentsOf(studentId)).toHaveLength(1)
    })

    it('records a change once when two copies arrive together', async () => {
      const studentId = await pupil('Esi Twice')
      const invoiceId = await bill(studentId, 30_000)
      // The second copy no longer fits the balance: it must get the first one's answer, not a refusal.
      const payment = op('payment.record', { id: randomUUID(), studentId, invoiceId, amountMinor: 20_000, method: 'cash' }, { atForm: true })
      const answers = await Promise.all([one(admin, payment), one(admin, { ...payment, atForm: false })])
      expect(answers.map((a) => a.status)).toEqual(['applied', 'applied'])
      expect(answers.filter((a) => a.replayed)).toHaveLength(1)
      expect(await paymentsOf(studentId)).toHaveLength(1)
    })

    it('saves a register for everyone or not at all, and what fits once they have moved on', async () => {
      const [stays, moved] = [await pupil('Yaa Stays'), await pupil('Kofi Moved')]
      await admin.save('student.update', { id: moved, changes: { classId: classB } })
      const taken = op('attendance.save', { classId: classA, date: '2026-10-01', records: [
        { studentId: stays, status: 'late' }, { studentId: moved, status: 'present' },
      ] }, { atForm: true })

      expect(await one(teacher, taken)).toMatchObject({
        status: 'rejected',
        error: { code: 'bad_request', details: { leftOut: [{ studentId: moved, name: 'Kofi Moved', reason: 'moved', className: 'Basic 8' }] } },
      })
      expect((await register(classA, '2026-10-01'))[stays]).toBeNull()

      // Nothing was saved, so nothing was settled: the same change can still be sent as a waiting one.
      expect(await one(teacher, { ...taken, atForm: false })).toMatchObject({ status: 'applied', leftOut: [{ studentId: moved }] })
      expect((await register(classA, '2026-10-01'))[stays]).toBe('late')
    })

    it('saves scores for everyone or not at all', async () => {
      const [here, ghost] = [await pupil('Abena Here'), randomUUID()]
      const ca = await one(teacher, op('ca.add', { subjectId: math, assessmentType: 'Quiz', maxScore: 10, entries: [
        { id: randomUUID(), studentId: here, score: 9 }, { id: randomUUID(), studentId: ghost, score: 7 },
      ] }, { atForm: true }))
      const exam = await one(teacher, op('result.save', { subjectId: math, entries: [
        { studentId: here, ca: 40, exam: 80, base: null }, { studentId: ghost, ca: 30, exam: 60, base: null },
      ] }, { atForm: true }))
      for (const answer of [ca, exam]) {
        expect(answer).toMatchObject({ status: 'rejected', error: { details: { leftOut: [{ studentId: ghost, reason: 'not_found' }] } } })
      }
      expect((await admin.get(`/ca-entries?studentId=${here}`)).body).toEqual([])
      expect((await admin.get(`/results?studentId=${here}`)).body).toEqual([])
    })

    it('stops at a score or a detail someone else changed, and saves the rest', async () => {
      const [first, second] = [await pupil('Adwoa First', { phone: '0200000001' }), await pupil('Afia Second')]
      await admin.save('result.save', { subjectId: math, entries: [{ studentId: first, ca: 40, exam: 80 }] })
      const scores = await one(teacher, op('result.save', { subjectId: math, entries: [
        { studentId: first, ca: 20, exam: 40, base: null }, { studentId: second, ca: 30, exam: 60, base: null },
      ] }, { atForm: true }))
      expect(scores).toMatchObject({ status: 'conflict', result: { saved: 1 }, conflicts: [{ studentId: first, server: { ca: 40, exam: 80 }, mine: { ca: 20, exam: 40 } }] })

      await admin.save('student.update', { id: first, changes: { phone: '0200000002' } })
      const edit = await one(admin, op('student.update', {
        id: first, changes: { name: 'Adwoa F. First', phone: '0200000003' }, before: { name: 'Adwoa First', phone: '0200000001' },
      }, { atForm: true }))
      // The pupil as they are now comes back, for the form to show.
      expect(edit).toMatchObject({
        status: 'conflict', conflicts: [{ field: 'phone', server: '0200000002', mine: '0200000003' }],
        result: { id: first, name: 'Adwoa F. First', phone: '0200000002', className: 'Basic 7' },
      })
    })
  })

  it('ignores the fields of an edit the person did not change, even when it overwrites', async () => {
    const id = await pupil('Efua Form', { phone: '0200000001', address: 'Old Road' })
    // While the form was open, the office moved the pupil and corrected the phone.
    await admin.save('student.update', { id, changes: { classId: classB, phone: '0200000002' } })
    const before = { name: 'Efua Form', classId: classA, phone: '0200000001', address: 'Old Road' }
    const wholeForm = { ...before, address: 'New Road' }
    expect(await one(admin, op('student.update', { id, changes: wholeForm, before }))).toMatchObject({ status: 'applied' })
    expect((await admin.get(`/students/${id}`)).body).toMatchObject({ address: 'New Road', phone: '0200000002', classId: classB })

    // "Use mine" for the name must not bring the old class and phone back with it.
    await admin.save('student.update', { id, changes: { name: 'Efua Theirs' } })
    expect(await one(admin, op('student.update', { id, changes: { ...before, name: 'Efua Mine' }, before, force: true }))).toMatchObject({ status: 'applied' })
    expect((await admin.get(`/students/${id}`)).body).toMatchObject({ name: 'Efua Mine', phone: '0200000002', classId: classB, address: 'New Road' })
  })

  it('keeps the register taken later, pupil by pupil, whichever arrives first', async () => {
    const [ama, yaw] = [await pupil('Ama Later'), await pupil('Yaw Later')]
    const date = '2026-10-02'
    const taken = (seconds: number, records: object[]) => op('attendance.save', { classId: classA, date, records }, { madeAt: ago(seconds) })

    // The 10:00 correction for Ama reaches the server before the 8:00 register for both.
    await send(teacher, taken(3600, [{ studentId: ama, status: 'late' }]))
    expect(await one(admin, taken(10_800, [{ studentId: ama, status: 'absent' }, { studentId: yaw, status: 'present' }])))
      .toMatchObject({ status: 'applied', result: { saved: 1, keptLater: [ama] } })
    expect(await register(classA, date)).toMatchObject({ [ama]: 'late', [yaw]: 'present' })

    // A computer whose clock runs a day fast can't make its register win for the next day.
    await send(teacher, taken(-86_400, [{ studentId: yaw, status: 'absent' }]))
    expect(await one(admin, taken(0, [{ studentId: yaw, status: 'excused' }]))).toMatchObject({ result: { saved: 1, keptLater: [] } })
    expect((await register(classA, date))[yaw]).toBe('excused')

    // Someone at the form is taking it now, however slow that computer's clock is.
    expect(await one(admin, { ...taken(86_400, [{ studentId: yaw, status: 'late' }]), atForm: true })).toMatchObject({ result: { saved: 1, keptLater: [] } })
    expect((await register(classA, date))[yaw]).toBe('late')
  })

  it('tells the parent about every payment, once', async () => {
    const studentId = await pupil('Kwame Paid', { parentId: parent!.parentId })
    const invoiceId = await bill(studentId, 50_000)
    const online = op('payment.record', { id: randomUUID(), studentId, invoiceId, amountMinor: 20_000, method: 'cash' }, { atForm: true })
    const offline = op('payment.record', { id: randomUUID(), studentId, invoiceId, amountMinor: 10_000, method: 'cheque' })
    const refused = op('payment.record', { id: randomUUID(), studentId, invoiceId, amountMinor: 90_000, method: 'cash' })
    await send(admin, online, offline, refused)
    await send(admin, online, offline)
    // Sent last: once its notification is out, a repeated one for the others would be too.
    await send(admin, op('payment.record', { id: randomUUID(), studentId, invoiceId, amountMinor: 5_000, method: 'cash' }))
    await expect.poll(() => phones.sent.some((s) => s.message.body.includes('GH₵ 50.00')), { timeout: 15_000 }).toBe(true)
    expect(phones.sent.map((s) => s.message.body).sort()).toEqual([
      expect.stringMatching(/received GH₵ 100\.00 for Kwame Paid \(receipt RCT-/),
      expect.stringMatching(/received GH₵ 200\.00 for Kwame Paid \(receipt RCT-/),
      expect.stringMatching(/received GH₵ 50\.00 for Kwame Paid \(receipt RCT-/),
    ])
  })

  it('bills a pupil once, however often the new bill is sent', async () => {
    const studentId = await pupil('Akua Billed')
    const id = randomUUID()
    const newBill = op('invoice.create', { id, studentId, lines: [{ description: 'Tuition', amountMinor: 150_000 }] }, { atForm: true })
    expect(await one(admin, newBill)).toMatchObject({ status: 'applied', result: { id, invoiceNo: expect.stringMatching(/^INV-/), balanceMinor: 150_000 } })
    expect(await one(admin, newBill)).toMatchObject({ status: 'applied', replayed: true, result: { id } })
    expect((await admin.get(`/invoices?studentId=${studentId}`)).body).toHaveLength(1)
    // Only people who handle money can bill.
    expect(await one(teacher, op('invoice.create', { id: randomUUID(), studentId, lines: [{ description: 'Tuition', amountMinor: 100 }] })))
      .toMatchObject({ status: 'rejected', error: { code: 'forbidden' } })
  })

  it('does not keep a second copy of a photo with the answer', async () => {
    const photoUrl = `data:image/png;base64,${'A'.repeat(4000)}`
    const admit = op('student.create', { id: randomUUID(), name: 'Maame Photo', gender: 'female', dateOfBirth: '2013-01-01', classId: classA, photoUrl }, { atForm: true })
    expect((await one(admin, admit)).result.photoUrl).toBe(photoUrl)
    const again = await one(admin, admit)
    expect(again).toMatchObject({ replayed: true, result: { name: 'Maame Photo' } })
    expect(again.result).not.toHaveProperty('photoUrl')
  })

  describe('when something goes wrong on the server', () => {
    // Pushes the school's receipt counter past what the server can read, so payments (only) fail unexpectedly.
    const setReceiptCounter = (value: string) => ctx.db.withBypass((tx) => sql`
      insert into school_counters (school_id, name, value) values (${schoolId}, 'receipt', ${value}::bigint)
      on conflict (school_id, name) do update set value = excluded.value`.execute(tx))

    it('says one change failed without stopping the others, and can take it again', async () => {
      const studentId = await pupil('Kojo Stuck')
      const invoiceId = await bill(studentId, 50_000)
      const payment = op('payment.record', { id: randomUUID(), studentId, invoiceId, amountMinor: 5_000, method: 'cash' })
      const taken = op('attendance.save', { classId: classA, date: '2026-10-05', records: [{ studentId, status: 'present' }] })
      await setReceiptCounter('9007199254740995')
      try {
        const res = await send(admin, payment, taken)
        expect(res.status).toBe(200)
        expect(res.body.results).toEqual([
          { opId: payment.opId, status: 'failed', error: { code: 'internal', message: expect.any(String) } },
          expect.objectContaining({ opId: taken.opId, status: 'applied' }),
        ])
      } finally { await setReceiptCounter('5000') }
      expect(await paymentsOf(studentId)).toHaveLength(0)
      expect(await keptOutcome(payment.opId)).toBeUndefined()

      expect(await one(admin, payment)).toMatchObject({ status: 'applied', result: { receiptNo: 'RCT-005001' } })
    })

    it('blames the server, not the change, when the database is down', async () => {
      const studentId = await pupil('Kwaku Outage')
      const taken = op('attendance.save', { classId: classA, date: '2026-10-06', records: [{ studentId, status: 'present' }] })
      healthyFor = 0
      expect((await send(admin, taken)).status).toBe(500)
      healthyFor = Infinity
      expect(await keptOutcome(taken.opId)).toBeUndefined()
      expect(await one(admin, taken)).toMatchObject({ status: 'applied' })
    })
  })

  it('has no second way in, where a rule could be missing', async () => {
    const id = randomUUID()
    const old = [
      admin.post('/students'), admin.patch(`/students/${id}`), admin.post('/parents'), admin.patch(`/parents/${id}`),
      admin.post('/ca-entries'), admin.put('/results'), admin.put('/attendance'), admin.post('/payments'),
      admin.post('/invoices'),
    ]
    for (const { status, body } of await Promise.all(old)) {
      expect(status).toBe(404)
      expect(body.error.message).toMatch(/^No route/)
    }
  })

  it('lets the desktop read the server’s clock, to correct its own', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/health', headers: { origin: 'http://localhost:3000' } })
    expect(String(res.headers['access-control-expose-headers'])).toContain('Date')
    expect(Math.abs(Date.now() - Date.parse(String(res.headers.date)))).toBeLessThan(60_000)
  })
})
