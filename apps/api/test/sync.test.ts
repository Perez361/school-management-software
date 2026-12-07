// Changes made offline and sent in later through POST /v1/sync/push.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addStaffLogin, as, hasDatabase, setUp, signUpSchool, type TestContext } from './helpers.js'

type Api = ReturnType<typeof as>
const op = (type: string, payload: unknown) => ({ opId: randomUUID(), type, payload, madeAt: new Date().toISOString() })

describe.skipIf(!hasDatabase)('offline changes (sync push)', () => {
  let ctx: TestContext
  let admin: Api
  let teacher: Api
  let other: Api
  let classId: string
  let math: string
  let otherStudentId: string

  const push = (api: Api, operations: unknown[]) => api.post('/sync/push', { operations })

  beforeAll(async () => {
    ctx = await setUp()
    const school = await signUpSchool(ctx, 'Sync School')
    admin = as(ctx, school.token)
    teacher = as(ctx, (await addStaffLogin(ctx, school, 'teacher')).token)
    classId = (await admin.post('/classes', { name: 'Basic 7', level: 'JHS 1' })).body.id
    math = (await admin.get('/subjects')).body.find((s: { code: string }) => s.code === 'MATH').id

    const otherSchool = await signUpSchool(ctx, 'Other School')
    other = as(ctx, otherSchool.token)
    const otherClass = (await other.post('/classes', { name: 'X', level: 'X' })).body.id
    otherStudentId = (await other.post('/students', { name: 'Not Yours', gender: 'male', dateOfBirth: '2013-01-01', classId: otherClass })).body.id
  })
  afterAll(async () => ctx?.close())

  it('applies a day of offline work in order, and only once', async () => {
    const studentId = randomUUID()
    const caId = randomUUID()
    const batch = [
      op('student.create', { id: studentId, name: 'Offline Kofi', gender: 'male', dateOfBirth: '2013-02-02', classId }),
      op('attendance.save', { classId, date: '2026-09-10', records: [{ studentId, status: 'present' }] }),
      op('ca.add', { subjectId: math, assessmentType: 'Class Test', maxScore: 20, entries: [{ id: caId, studentId, score: 15 }] }),
      op('result.save', { subjectId: math, entries: [{ studentId, ca: 30, exam: 70, base: null }] }),
    ]
    const first = await push(admin, batch)
    expect(first.status).toBe(200)
    expect(first.body.results.map((r: { status: string }) => r.status)).toEqual(['applied', 'applied', 'applied', 'applied'])
    // The student number is given by the server when the change arrives.
    expect(first.body.results[0].result.studentNo).toMatch(/-\d{4}-0001$/)

    // Resending (e.g. after a dropped connection) changes nothing.
    const again = await push(admin, batch)
    expect(again.body.results.every((r: { replayed?: boolean }) => r.replayed)).toBe(true)
    expect((await admin.get(`/ca-entries?studentId=${studentId}`)).body).toHaveLength(1)
    expect((await admin.get(`/attendance/summary?studentId=${studentId}`)).body.totalDays).toBe(1)
    expect((await admin.get(`/results?studentId=${studentId}`)).body).toEqual([expect.objectContaining({ total: 65, grade: 'C' })])
  })

  it('flags a score someone else changed meanwhile, and overwrites only when forced', async () => {
    const studentId = (await admin.post('/students', { name: 'Ama', gender: 'female', dateOfBirth: '2013-01-01', classId })).body.id
    // Online, someone saves Ama's result while this desktop is offline.
    await admin.put('/results', { subjectId: math, entries: [{ studentId, ca: 40, exam: 80 }] })

    // The offline desktop never saw that result (base: null) and saved its own.
    const offline = op('result.save', { subjectId: math, entries: [{ studentId, ca: 20, exam: 40, base: null }] })
    const res = await push(teacher, [offline])
    expect(res.body.results[0]).toMatchObject({
      status: 'conflict',
      conflicts: [{ studentId, base: null, server: { ca: 40, exam: 80 }, mine: { ca: 20, exam: 40 } }],
    })
    expect((await admin.get(`/results?studentId=${studentId}`)).body[0].total).toBe(80)

    // After review, "use mine" resends it as a new forced change.
    const forced = await push(teacher, [op('result.save', { subjectId: math, force: true, entries: [{ studentId, ca: 20, exam: 40, base: null }] })])
    expect(forced.body.results[0].status).toBe('applied')
    expect((await admin.get(`/results?studentId=${studentId}`)).body[0].total).toBe(40)
  })

  it('merges offline edits field by field', async () => {
    const student = (await admin.post('/students', { name: 'Yaw Boateng', gender: 'male', dateOfBirth: '2013-01-01', classId, phone: '0200000001' })).body
    // Online: someone changes the phone number.
    await admin.patch(`/students/${student.id}`, { phone: '0200000002' })
    // Offline (from the old copy): the name and the phone were edited.
    const res = await push(admin, [op('student.update', {
      id: student.id,
      changes: { name: 'Yaw K. Boateng', phone: '0200000003' },
      before: { name: 'Yaw Boateng', phone: '0200000001' },
    })])
    expect(res.body.results[0]).toMatchObject({
      status: 'conflict',
      conflicts: [{ field: 'phone', before: '0200000001', server: '0200000002', mine: '0200000003' }],
    })
    const now = (await admin.get(`/students/${student.id}`)).body
    expect(now).toMatchObject({ name: 'Yaw K. Boateng', phone: '0200000002' })
  })

  it('records offline cash as provisional and refuses overpayments', async () => {
    const studentId = (await admin.post('/students', { name: 'Esi', gender: 'female', dateOfBirth: '2013-01-01', classId })).body.id
    const invoiceId = (await admin.post('/invoices', { studentId, lines: [{ description: 'Tuition', amountMinor: 100000 }] })).body.id
    const paymentId = randomUUID()
    const res = await push(admin, [
      op('payment.record', { id: paymentId, studentId, invoiceId, amountMinor: 60000, method: 'cash' }),
      op('payment.record', { id: randomUUID(), studentId, invoiceId, amountMinor: 60000, method: 'cash' }),
    ])
    expect(res.body.results[0]).toMatchObject({ status: 'applied', result: { id: paymentId, isProvisional: true, receiptNo: expect.stringMatching(/^RCT-/) } })
    expect(res.body.results[1]).toMatchObject({ status: 'rejected', error: { code: 'conflict', details: { balanceMinor: 40000 } } })
  })

  it('checks each change against the role of the person who made it', async () => {
    const studentId = (await admin.post('/students', { name: 'Kwesi', gender: 'male', dateOfBirth: '2013-01-01', classId })).body.id
    const res = await push(teacher, [
      op('attendance.save', { classId, date: '2026-09-11', records: [{ studentId, status: 'late' }] }),
      op('payment.record', { id: randomUUID(), studentId, amountMinor: 1000, method: 'cash' }),
      op('student.update', { id: studentId, changes: { name: 'Hacked' } }),
    ])
    expect(res.body.results.map((r: { status: string }) => r.status)).toEqual(['applied', 'rejected', 'rejected'])
    expect(res.body.results[1].error.code).toBe('forbidden')
  })

  it('rejects unknown, invalid and other-school changes without stopping the rest', async () => {
    const studentId = (await admin.post('/students', { name: 'Abena', gender: 'female', dateOfBirth: '2013-01-01', classId })).body.id
    const res = await push(admin, [
      op('student.delete_everything', {}),
      op('attendance.save', { classId, date: 'not-a-date', records: [] }),
      op('attendance.save', { classId, date: '2026-09-12', records: [{ studentId: otherStudentId, status: 'present' }] }),
      op('attendance.save', { classId, date: '2026-09-12', records: [{ studentId, status: 'present' }] }),
    ])
    expect(res.body.results.map((r: { status: string }) => r.status)).toEqual(['rejected', 'rejected', 'rejected', 'applied'])
    expect(res.body.results[1].error.code).toBe('validation')
    // The other school's student was never touched.
    expect((await other.get(`/attendance/summary?studentId=${otherStudentId}`)).body.totalDays).toBe(0)
  })
})
