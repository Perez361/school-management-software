// School A's admin tries every way we can think of to reach School B's data.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addStaffLogin, as, hasDatabase, refused, setUp, signUpSchool, type TestContext } from './helpers.js'

describe.skipIf(!hasDatabase)('one school cannot reach another school’s data', () => {
  let ctx: TestContext
  let a: ReturnType<typeof as>
  let b: ReturnType<typeof as>
  const B = {} as { classId: string; parentId: string; studentId: string; subjectId: string; invoiceId: string; staffId: string; userId: string; feeItemId: string; paymentId: string }

  beforeAll(async () => {
    ctx = await setUp()
    const schoolA = await signUpSchool(ctx, 'School A')
    const schoolB = await signUpSchool(ctx, 'School B')
    a = as(ctx, schoolA.token)
    b = as(ctx, schoolB.token)

    B.classId = (await b.post('/classes', { name: 'B Class', level: 'JHS 1' })).body.id
    B.parentId = (await b.save('parent.create', { name: 'B Parent', phone: '+233200000001' })).id
    B.studentId = (await b.save('student.create', { name: 'B Student', gender: 'female', dateOfBirth: '2013-01-01', classId: B.classId, parentId: B.parentId })).id
    B.subjectId = (await b.get('/subjects')).body[0].id
    B.feeItemId = (await b.post('/fee-items', { name: 'Tuition', amountMinor: 100000 })).body.id
    B.invoiceId = (await b.save('invoice.create', { studentId: B.studentId, lines: [{ description: 'Tuition', amountMinor: 100000 }] })).id
    B.paymentId = (await b.save('payment.record', { studentId: B.studentId, invoiceId: B.invoiceId, amountMinor: 1000, method: 'cash' })).id
    const teacher = await addStaffLogin(ctx, schoolB, 'teacher')
    B.userId = teacher.userId
    B.staffId = (await b.get('/staff')).body[0].id
  })
  afterAll(async () => ctx?.close())

  it('does not list B’s records', async () => {
    for (const path of ['/students?status=all', '/parents', '/classes', '/staff', '/users', '/payments']) {
      const res = await a.get(path)
      expect(res.status, path).toBe(200)
      const ids = res.body.map((r: { id: string }) => r.id)
      expect(ids, path).not.toContain(B.studentId)
      expect(ids, path).not.toContain(B.parentId)
      expect(ids, path).not.toContain(B.classId)
      expect(ids, path).not.toContain(B.staffId)
      expect(ids, path).not.toContain(B.userId)
      expect(ids, path).not.toContain(B.paymentId)
    }
  })

  it('cannot read B’s records by id', async () => {
    expect((await a.get(`/students/${B.studentId}`)).status).toBe(404)
    expect((await a.get(`/parents/${B.parentId}`)).status).toBe(404)
    expect((await a.get(`/invoices/${B.invoiceId}`)).status).toBe(404)
    expect((await a.get(`/students/${B.studentId}/report-card`)).status).toBe(404)
  })

  it('cannot change or delete B’s records', async () => {
    expect(await a.trySave('student.update', { id: B.studentId, changes: { name: 'Hacked' } })).toMatchObject(refused('not_found'))
    expect((await a.patch(`/classes/${B.classId}`, { name: 'Hacked' })).status).toBe(404)
    expect(await a.trySave('parent.update', { id: B.parentId, changes: { name: 'Hacked' } })).toMatchObject(refused('not_found'))
    expect((await a.patch(`/users/${B.userId}`, { status: 'disabled' })).status).toBe(404)
    expect((await a.put(`/users/${B.userId}/password`, { newPassword: 'hijacked-pass' })).status).toBe(404)
    expect((await a.delete(`/students/${B.studentId}`)).status).toBe(404)
    expect((await a.delete(`/staff/${B.staffId}`)).status).toBe(404)
    expect((await a.post(`/payments/${B.paymentId}/reverse`, { reason: 'test' })).status).toBe(404)
    expect((await a.post(`/invoices/${B.invoiceId}/void`, { reason: 'test' })).status).toBe(404)
    expect((await a.delete(`/fee-items/${B.feeItemId}`)).status).toBe(404)

    // B's data is untouched.
    const student = await b.get(`/students/${B.studentId}`)
    expect(student.body.name).toBe('B Student')
  })

  it('cannot attach its own records to B’s records', async () => {
    expect(await a.trySave('student.create', { name: 'Sneaky', gender: 'male', dateOfBirth: '2013-01-01', classId: B.classId })).toMatchObject(refused('not_found'))
    expect(await a.trySave('invoice.create', { studentId: B.studentId, lines: [{ description: 'X', amountMinor: 1 }] })).toMatchObject(refused('not_found'))
    expect(await a.trySave('payment.record', { studentId: B.studentId, amountMinor: 100, method: 'cash' })).toMatchObject(refused('not_found'))
    expect(await a.trySave('ca.add', { subjectId: B.subjectId, assessmentType: 'Test', maxScore: 10, entries: [{ studentId: B.studentId, score: 5 }] })).toMatchObject(refused('not_found'))
    expect(await a.trySave('result.save', { subjectId: B.subjectId, entries: [{ studentId: B.studentId, ca: 10, exam: 10 }] })).toMatchObject(refused('not_found'))
    expect(await a.trySave('attendance.save', { classId: B.classId, date: '2026-09-08', records: [{ studentId: B.studentId, status: 'absent' }] })).toMatchObject(refused('not_found'))
    expect((await a.post('/promotions', { classId: B.classId, nextClassId: null })).status).toBe(404)
  })

  it('cannot use B’s term or B’s student in its own requests', async () => {
    const bTerm = (await b.get('/school')).body.currentTerm.id
    expect((await a.get(`/results?termId=${bTerm}`)).status).toBe(404)
    const aClass = (await a.post('/classes', { name: 'A Class', level: 'JHS 1' })).body.id
    const aSubject = (await a.get('/subjects')).body[0].id
    const mixed = await a.trySave('ca.add', { subjectId: aSubject, assessmentType: 'Test', maxScore: 10, entries: [{ studentId: B.studentId, score: 5 }] })
    expect(mixed).toMatchObject(refused('bad_request'))
    const register = await a.trySave('attendance.save', { classId: aClass, date: '2026-09-08', records: [{ studentId: B.studentId, status: 'absent' }] })
    expect(register).toMatchObject(refused('bad_request'))
  })

  // The desktop chooses the id of a new record.
  it('cannot take over B’s record by adding one with the same id', async () => {
    const classId = (await a.post('/classes', { name: 'A Second Class', level: 'JHS 1' })).body.id
    expect(await a.trySave('student.create', { id: B.studentId, name: 'Taken Over', gender: 'male', dateOfBirth: '2013-01-01', classId })).toMatchObject(refused('conflict'))
    expect(await a.trySave('parent.create', { id: B.parentId, name: 'Taken Over', phone: '+233200000002' })).toMatchObject(refused('conflict'))
    expect((await b.get(`/students/${B.studentId}`)).body).toMatchObject({ name: 'B Student', parentName: 'B Parent' })
  })

  it('B’s settings cannot be changed by A', async () => {
    await a.put('/school', { name: 'School A Renamed' })
    expect((await b.get('/school')).body.name).toBe('School B')
  })
})
