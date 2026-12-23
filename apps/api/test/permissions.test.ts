// Each role reaches only what @sms/shared/permissions allows.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addStaffLogin, as, hasDatabase, refused, setUp, signUpSchool, type TestContext } from './helpers.js'

describe.skipIf(!hasDatabase)('role permissions', () => {
  let ctx: TestContext
  let admin: ReturnType<typeof as>
  let teacher: ReturnType<typeof as>
  let accountant: ReturnType<typeof as>
  let classId: string
  let studentId: string
  let subjectId: string

  beforeAll(async () => {
    ctx = await setUp()
    const school = await signUpSchool(ctx, 'Permissions School')
    admin = as(ctx, school.token)
    teacher = as(ctx, (await addStaffLogin(ctx, school, 'teacher')).token)
    accountant = as(ctx, (await addStaffLogin(ctx, school, 'accountant')).token)
    classId = (await admin.post('/classes', { name: 'Basic 7', level: 'JHS 1' })).body.id
    studentId = (await admin.save('student.create', { name: 'Kofi', gender: 'male', dateOfBirth: '2013-01-01', classId })).id
    subjectId = (await admin.get('/subjects')).body[0].id
  })
  afterAll(async () => ctx?.close())

  it('lets every role read the basics', async () => {
    const paths = ['/school', '/classes', '/subjects', '/students', '/dashboard', `/students/${studentId}/report-card`]
    const checks = [admin, teacher, accountant].flatMap((api) => paths.map(async (path) => [path, (await api.get(path)).status]))
    for (const [path, status] of await Promise.all(checks)) expect(status, String(path)).toBe(200)
  })

  it('lets only admins manage students, staff, users, classes, settings and promotion', async () => {
    for (const api of [teacher, accountant]) {
      expect(await api.trySave('student.create', { name: 'X Y', gender: 'male', dateOfBirth: '2013-01-01', classId })).toMatchObject(refused('forbidden'))
      expect(await api.trySave('student.update', { id: studentId, changes: { name: 'X Y' } })).toMatchObject(refused('forbidden'))
      expect(await api.trySave('parent.create', { name: 'X Y', phone: '+233200000001' })).toMatchObject(refused('forbidden'))
      expect((await api.get('/staff')).status).toBe(403)
      expect((await api.post('/staff', { name: 'X Y', jobTitle: 'Teacher' })).status).toBe(403)
      expect((await api.get('/users')).status).toBe(403)
      expect((await api.post('/classes', { name: 'X', level: 'X' })).status).toBe(403)
      expect((await api.put('/school', { name: 'Renamed' })).status).toBe(403)
      expect((await api.post('/promotions', { classId, nextClassId: null })).status).toBe(403)
      expect((await api.get('/parents')).status).toBe(403)
    }
  })

  it('lets teachers record scores and attendance, but not fees', async () => {
    await teacher.save('ca.add', { subjectId, assessmentType: 'Test', maxScore: 10, entries: [{ studentId, score: 7 }] })
    await teacher.save('result.save', { subjectId, entries: [{ studentId, ca: 30, exam: 60 }] })
    await teacher.save('attendance.save', { classId, date: '2026-09-08', records: [{ studentId, status: 'present' }] })
    expect((await teacher.get('/invoices')).status).toBe(403)
    expect(await teacher.trySave('payment.record', { studentId, amountMinor: 100, method: 'cash' })).toMatchObject(refused('forbidden'))
  })

  it('lets accountants handle fees, but not scores or attendance', async () => {
    expect((await accountant.post('/fee-items', { name: 'Tuition', amountMinor: 50000 })).status).toBe(201)
    expect((await accountant.get('/invoices')).status).toBe(200)
    expect((await accountant.get('/fees/summary')).status).toBe(200)
    await accountant.save('payment.record', { studentId, amountMinor: 100, method: 'cash' })
    expect(await accountant.trySave('result.save', { subjectId, entries: [{ studentId, ca: 30, exam: 60 }] })).toMatchObject(refused('forbidden'))
    expect((await accountant.get('/ca-entries')).status).toBe(403)
    expect(await accountant.trySave('ca.add', { subjectId, assessmentType: 'Test', maxScore: 10, entries: [{ studentId, score: 7 }] })).toMatchObject(refused('forbidden'))
    expect(await accountant.trySave('attendance.save', { classId, date: '2026-09-08', records: [{ studentId, status: 'absent' }] })).toMatchObject(refused('forbidden'))
  })
})
