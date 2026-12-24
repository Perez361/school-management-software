// Changes made offline and sent in later through POST /v1/sync/push.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addStaffLogin, as, hasDatabase, refused, setUp, signUpSchool, type TestContext } from './helpers.js'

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
    otherStudentId = (await other.save('student.create', { name: 'Not Yours', gender: 'male', dateOfBirth: '2013-01-01', classId: otherClass })).id
  })
  afterAll(async () => ctx?.close())

  it('applies a day of offline work in order, and only once', async () => {
    const studentId = randomUUID()
    const caId = randomUUID()
    const batch = [
      op('student.create', { id: studentId, name: 'Offline Kofi', gender: 'male', dateOfBirth: '2013-02-02', classId }),
      op('attendance.save', { classId, date: '2026-09-10', records: [{ studentId, status: 'present' }] }),
      op('ca.add', { subjectId: math, assessmentType: 'Class Test', maxScore: 20, entries: [{ id: caId, studentId, score: 15 }] }),
      // Kept by an older desktop, which sent its own CA: the scores decide (15 / 20 × 50 = 37.5).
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
    expect((await admin.get(`/results?studentId=${studentId}`)).body).toEqual([expect.objectContaining({ ca: 37.5, total: 72.5, grade: 'B' })])
  })

  it('flags a score someone else changed meanwhile, and overwrites only when forced', async () => {
    const studentId = (await admin.save('student.create', { name: 'Ama', gender: 'female', dateOfBirth: '2013-01-01', classId })).id
    // Online, someone saves Ama's result while this desktop is offline.
    await admin.save('result.save', { subjectId: math, entries: [{ studentId, exam: 80 }] })

    // The offline desktop never saw that result (base: null) and saved its own.
    const offline = op('result.save', { subjectId: math, entries: [{ studentId, exam: 40, base: null }] })
    const res = await push(teacher, [offline])
    expect(res.body.results[0]).toMatchObject({
      status: 'conflict',
      conflicts: [{ studentId, base: null, server: { exam: 80 }, mine: { exam: 40 } }],
    })
    expect((await admin.get(`/results?studentId=${studentId}`)).body[0].exam).toBe(80)

    // After review, "use mine" resends it as a new forced change.
    const forced = await push(teacher, [op('result.save', { subjectId: math, force: true, entries: [{ studentId, exam: 40, base: null }] })])
    expect(forced.body.results[0].status).toBe('applied')
    expect((await admin.get(`/results?studentId=${studentId}`)).body[0].exam).toBe(40)
  })

  it('merges offline edits field by field', async () => {
    const student = await admin.save('student.create', { name: 'Yaw Boateng', gender: 'male', dateOfBirth: '2013-01-01', classId, phone: '0200000001' })
    // Online: someone changes the phone number.
    await admin.save('student.update', { id: student.id, changes: { phone: '0200000002' } })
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
    const studentId = (await admin.save('student.create', { name: 'Esi', gender: 'female', dateOfBirth: '2013-01-01', classId })).id
    const invoiceId = (await admin.save('invoice.create', { studentId, lines: [{ description: 'Tuition', amountMinor: 100000 }] })).id
    const paymentId = randomUUID()
    const res = await push(admin, [
      op('payment.record', { id: paymentId, studentId, invoiceId, amountMinor: 60000, method: 'cash' }),
      op('payment.record', { id: randomUUID(), studentId, invoiceId, amountMinor: 60000, method: 'cash' }),
    ])
    expect(res.body.results[0]).toMatchObject({ status: 'applied', result: { id: paymentId, isProvisional: true, receiptNo: expect.stringMatching(/^RCT-/) } })
    expect(res.body.results[1]).toMatchObject({ status: 'rejected', error: { code: 'conflict', details: { balanceMinor: 40000 } } })
  })

  it('checks each change against the role of the person who made it', async () => {
    const studentId = (await admin.save('student.create', { name: 'Kwesi', gender: 'male', dateOfBirth: '2013-01-01', classId })).id
    const res = await push(teacher, [
      op('attendance.save', { classId, date: '2026-09-11', records: [{ studentId, status: 'late' }] }),
      op('payment.record', { id: randomUUID(), studentId, amountMinor: 1000, method: 'cash' }),
      op('student.update', { id: studentId, changes: { name: 'Hacked' } }),
    ])
    expect(res.body.results.map((r: { status: string }) => r.status)).toEqual(['applied', 'rejected', 'rejected'])
    expect(res.body.results[1].error.code).toBe('forbidden')
  })

  it('saves an offline register for everyone still in the class and names who moved', async () => {
    const basic8 = (await admin.post('/classes', { name: 'Basic 8', level: 'JHS 2' })).body.id
    const ama = (await admin.save('student.create', { name: 'Ama Mensah', gender: 'female', dateOfBirth: '2013-03-14', classId })).id
    const kofi = (await admin.save('student.create', { name: 'Kofi Boateng', gender: 'male', dateOfBirth: '2012-11-02', classId })).id
    const neverAdmitted = randomUUID()
    // While the teacher was offline, the head moved Kofi to Basic 8.
    await admin.save('student.update', { id: kofi, changes: { classId: basic8 } })

    const res = await push(teacher, [op('attendance.save', { classId, date: '2026-09-14', records: [
      { studentId: ama, status: 'present' }, { studentId: kofi, status: 'late' }, { studentId: neverAdmitted, status: 'present' },
    ] })])
    expect(res.body.results[0]).toMatchObject({
      status: 'applied',
      result: { saved: 1 },
      leftOut: [
        { studentId: kofi, name: 'Kofi Boateng', reason: 'moved', className: 'Basic 8' },
        { studentId: neverAdmitted, name: null, reason: 'not_found', className: null },
      ],
    })
    expect((await admin.get(`/attendance?classId=${classId}&date=2026-09-14`)).body)
      .toContainEqual(expect.objectContaining({ studentId: ama, status: 'present' }))
    expect((await admin.get(`/attendance/summary?studentId=${kofi}`)).body.totalDays).toBe(0)

    // Nobody in it is in the class: nothing to save, refused with the reasons.
    const none = await push(teacher, [op('attendance.save', { classId, date: '2026-09-15', records: [{ studentId: kofi, status: 'present' }] })])
    expect(none.body.results[0]).toMatchObject({ status: 'rejected', error: { details: { leftOut: [{ studentId: kofi, reason: 'moved' }] } } })

    // With someone at the form it is all or nothing: the screen shows the error at once.
    expect(await teacher.trySave('attendance.save', { classId, date: '2026-09-16', records: [{ studentId: ama, status: 'present' }, { studentId: kofi, status: 'present' }] })).toMatchObject(refused('bad_request'))
  })

  it('saves offline exam and CA scores for pupils on the records and names the rest', async () => {
    const esi = (await admin.save('student.create', { name: 'Esi Owusu', gender: 'female', dateOfBirth: '2013-07-21', classId })).id
    const ghost = randomUUID()
    const res = await push(teacher, [
      op('result.save', { subjectId: math, entries: [{ studentId: esi, exam: 80, base: null }, { studentId: ghost, exam: 60, base: null }] }),
      op('ca.add', { subjectId: math, assessmentType: 'Quiz', maxScore: 10, entries: [{ id: randomUUID(), studentId: esi, score: 9 }, { id: randomUUID(), studentId: ghost, score: 7 }] }),
    ])
    expect(res.body.results[0]).toMatchObject({ status: 'applied', leftOut: [{ studentId: ghost, reason: 'not_found' }] })
    expect(res.body.results[1]).toMatchObject({ status: 'applied', leftOut: [{ studentId: ghost, reason: 'not_found' }] })
    expect((await admin.get(`/results?studentId=${esi}`)).body).toEqual([expect.objectContaining({ ca: 45, total: 85 })])
    expect((await admin.get(`/ca-entries?studentId=${esi}`)).body).toHaveLength(1)
    // A change that saved everyone says nothing about who was left out.
    const all = await push(teacher, [op('result.save', { subjectId: math, entries: [{ studentId: esi, exam: 81 }] })])
    expect(all.body.results[0].leftOut).toBeUndefined()
  })

  it('records cash handed back after an offline payment was refused', async () => {
    const studentId = (await admin.save('student.create', { name: 'Yaa Asantewaa', gender: 'female', dateOfBirth: '2013-05-05', classId })).id
    const refused = randomUUID()
    const res = await push(admin, [op('payment.handBack', {
      studentId, amountMinor: 50_000, refusedOpId: refused, reason: 'The payment is more than the balance owed',
    })])
    expect(res.body.results[0]).toMatchObject({ status: 'applied' })
    const entry = await ctx.db.withBypass((tx) => tx.selectFrom('auditLog').select(['action', 'entityId', 'data'])
      .where('action', '=', 'payment.cash_handed_back').where('entityId', '=', studentId).executeTakeFirstOrThrow())
    expect(entry.data).toMatchObject({ amountMinor: 50_000, refusedOpId: refused })
    // Only people who handle money can record it.
    const teacherTry = await push(teacher, [op('payment.handBack', { studentId, amountMinor: 100 })])
    expect(teacherTry.body.results[0]).toMatchObject({ status: 'rejected', error: { code: 'forbidden' } })
  })

  it('rejects unknown, invalid and other-school changes without stopping the rest', async () => {
    const studentId = (await admin.save('student.create', { name: 'Abena', gender: 'female', dateOfBirth: '2013-01-01', classId })).id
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
