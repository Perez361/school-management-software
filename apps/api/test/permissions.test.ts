// Each role reaches only what @sms/shared/permissions allows.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addStaffLogin, as, hasDatabase, setUp, signUpSchool, type TestContext } from './helpers.js'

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
    studentId = (await admin.post('/students', { name: 'Kofi', gender: 'male', dateOfBirth: '2013-01-01', classId })).body.id
    subjectId = (await admin.get('/subjects')).body[0].id
  })
  afterAll(async () => ctx?.close())

  it('lets every role read the basics', async () => {
    for (const api of [admin, teacher, accountant]) {
      expect((await api.get('/school')).status).toBe(200)
      expect((await api.get('/classes')).status).toBe(200)
      expect((await api.get('/subjects')).status).toBe(200)
      expect((await api.get('/students')).status).toBe(200)
      expect((await api.get('/dashboard')).status).toBe(200)
      expect((await api.get(`/students/${studentId}/report-card`)).status).toBe(200)
    }
  })

  it('lets only admins manage students, staff, users, classes, settings and promotion', async () => {
    for (const api of [teacher, accountant]) {
      expect((await api.post('/students', { name: 'X', gender: 'male', dateOfBirth: '2013-01-01', classId })).status).toBe(403)
      expect((await api.patch(`/students/${studentId}`, { name: 'X' })).status).toBe(403)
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
    expect((await teacher.post('/ca-entries', { subjectId, assessmentType: 'Test', maxScore: 10, entries: [{ studentId, score: 7 }] })).status).toBe(201)
    expect((await teacher.put('/results', { subjectId, entries: [{ studentId, ca: 30, exam: 60 }] })).status).toBe(200)
    expect((await teacher.put('/attendance', { classId, date: '2026-09-08', records: [{ studentId, status: 'present' }] })).status).toBe(200)
    expect((await teacher.get('/invoices')).status).toBe(403)
    expect((await teacher.post('/payments', { studentId, amountMinor: 100, method: 'cash' })).status).toBe(403)
  })

  it('lets accountants handle fees, but not scores or attendance', async () => {
    expect((await accountant.post('/fee-items', { name: 'Tuition', amountMinor: 50000 })).status).toBe(201)
    expect((await accountant.get('/invoices')).status).toBe(200)
    expect((await accountant.get('/fees/summary')).status).toBe(200)
    expect((await accountant.put('/results', { subjectId, entries: [{ studentId, ca: 30, exam: 60 }] })).status).toBe(403)
    expect((await accountant.get('/ca-entries')).status).toBe(403)
    expect((await accountant.put('/attendance', { classId, date: '2026-09-08', records: [{ studentId, status: 'absent' }] })).status).toBe(403)
  })
})
