// End-to-end checks of the calculations the school relies on.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { computeResult } from '../src/routes/assessment.js'
import { academicPeriodFor } from '../src/lib/school-setup.js'
import { as, hasDatabase, refused, setUp, signUpSchool, type TestContext, type TestSchool } from './helpers.js'

describe('grading formula (unchanged from the desktop app)', () => {
  it('adds CA (out of 50) to half the exam (out of 100)', () => {
    expect(computeResult(40, 90)).toEqual({ ca: 40, exam: 90, total: 85, grade: 'A', remark: 'Excellent' })
    expect(computeResult(25, 50)).toEqual({ ca: 25, exam: 50, total: 50, grade: 'D', remark: 'Average' })
    expect(computeResult(10, 20)).toMatchObject({ total: 20, grade: 'F' })
  })
})

describe('academic calendar defaults', () => {
  it('maps months to Ghana’s three terms', () => {
    expect(academicPeriodFor(new Date('2026-10-01'))).toEqual({ yearName: '2026/2027', termSequence: 1 })
    expect(academicPeriodFor(new Date('2027-02-15'))).toEqual({ yearName: '2026/2027', termSequence: 2 })
    expect(academicPeriodFor(new Date('2027-06-01'))).toEqual({ yearName: '2026/2027', termSequence: 3 })
  })
})

describe.skipIf(!hasDatabase)('school workflow', () => {
  let ctx: TestContext
  let school: TestSchool
  let api: ReturnType<typeof as>
  let basic7: string
  let basic8: string
  let math: string
  let english: string
  const students: Record<string, string> = {}

  beforeAll(async () => {
    ctx = await setUp()
    school = await signUpSchool(ctx, 'Workflow School')
    api = as(ctx, school.token)
    basic7 = (await api.post('/classes', { name: 'Basic 7', level: 'JHS 1' })).body.id
    basic8 = (await api.post('/classes', { name: 'Basic 8', level: 'JHS 2' })).body.id
    const subjects = (await api.get('/subjects')).body as { id: string; code: string }[]
    math = subjects.find((s) => s.code === 'MATH')!.id
    english = subjects.find((s) => s.code === 'ENG')!.id
    const parent = (await api.save('parent.create', { name: 'Kwame Mensah', phone: '+233241112222' })).id
    for (const name of ['Abena', 'Kofi', 'Esi', 'Yaw']) {
      const student = await api.save('student.create', { name, gender: name === 'Kofi' || name === 'Yaw' ? 'male' : 'female', dateOfBirth: '2013-03-14', classId: basic7, parentId: name === 'Yaw' ? null : parent, admittedOn: '2026-09-01' })
      students[name] = student.id
    }
  })
  afterAll(async () => ctx?.close())

  it('numbers students per school and year', async () => {
    const list = (await api.get(`/students?classId=${basic7}`)).body as { studentNo: string }[]
    expect(list.map((s) => s.studentNo).sort()).toEqual([1, 2, 3, 4].map((n) => `${school.code}-2026-000${n}`))
  })

  it('assigns subjects to a class', async () => {
    const res = await api.put(`/classes/${basic7}/subjects`, { subjectIds: [math, english] })
    expect(res.body.map((s: { id: string }) => s.id).sort()).toEqual([math, english].sort())
    const classes = (await api.get('/classes')).body
    expect(classes.find((c: { id: string }) => c.id === basic7)).toMatchObject({ studentCount: 4 })
  })

  it('totals CA scores out of 50', async () => {
    await api.save('ca.add', { subjectId: math, assessmentType: 'Class Test', maxScore: 20, entries: [{ studentId: students.Abena, score: 16 }] })
    await api.save('ca.add', { subjectId: math, assessmentType: 'Homework', maxScore: 10, entries: [{ studentId: students.Abena, score: 8 }] })
    const scores = (await api.get(`/ca-scores?classId=${basic7}&subjectId=${math}`)).body
    // (16 + 8) / (20 + 10) × 50 = 40
    expect(scores).toEqual([expect.objectContaining({ studentId: students.Abena, caTotal: 40, entryCount: 2 })])
    const tooHigh = await api.trySave('ca.add', { subjectId: math, assessmentType: 'Quiz', maxScore: 10, entries: [{ studentId: students.Abena, score: 11 }] })
    expect(tooHigh).toMatchObject(refused('bad_request'))
  })

  it('saves results, then updates them on a second save', async () => {
    const saved = async () => (await api.get(`/results?classId=${basic7}&subjectId=${math}`)).body as { studentId: string }[]
    const of = (name: string, rows: { studentId: string }[]) => rows.find((r) => r.studentId === students[name])
    await api.save('result.save', { subjectId: math, entries: [
      { studentId: students.Abena, ca: 40, exam: 90 },   // 85
      { studentId: students.Kofi, ca: 35, exam: 70 },    // 70
      { studentId: students.Esi, ca: 35, exam: 70 },     // 70 (tie with Kofi)
      { studentId: students.Yaw, ca: 20, exam: 40 },     // 40
    ] })
    expect(of('Abena', await saved())).toMatchObject({ total: 85, grade: 'A', remark: 'Excellent' })

    await api.save('result.save', { subjectId: math, entries: [{ studentId: students.Yaw, ca: 22, exam: 40 }] })
    const all = await saved()
    expect(of('Yaw', all)).toMatchObject({ total: 42, grade: 'E' })
    expect(all).toHaveLength(4)
  })

  it('ranks the class on report cards, with ties sharing a position', async () => {
    const card = async (name: string) => (await api.get(`/students/${students[name]}/report-card`)).body
    const abena = await card('Abena')
    expect(abena).toMatchObject({ position: 1, classSize: 4, average: 85, student: { className: 'Basic 7' } })
    expect(abena.results).toEqual([expect.objectContaining({ subject: 'Mathematics', total: 85, grade: 'A' })])
    expect((await card('Kofi')).position).toBe(2)
    expect((await card('Esi')).position).toBe(2)
    expect((await card('Yaw')).position).toBe(4)
  })

  it('takes the register and summarises attendance', async () => {
    const records = [
      { studentId: students.Abena, status: 'present' },
      { studentId: students.Kofi, status: 'absent' },
      { studentId: students.Esi, status: 'late' },
      { studentId: students.Yaw, status: 'present' },
    ]
    await api.save('attendance.save', { classId: basic7, date: '2026-09-08', records })
    // Correcting the same day updates rather than duplicates.
    await api.save('attendance.save', { classId: basic7, date: '2026-09-08', records: [{ studentId: students.Kofi, status: 'excused' }] })
    await api.save('attendance.save', { classId: basic7, date: '2026-09-09', records: [{ studentId: students.Kofi, status: 'absent' }] })

    const register = (await api.get(`/attendance?classId=${basic7}&date=2026-09-08`)).body
    expect(register.find((r: { studentId: string }) => r.studentId === students.Kofi).status).toBe('excused')
    const kofi = (await api.get(`/attendance/summary?studentId=${students.Kofi}`)).body
    expect(kofi).toEqual({ totalDays: 2, present: 0, absent: 1, late: 0, excused: 1 })
    const summary = (await api.get(`/attendance/class-summary?classId=${basic7}`)).body
    expect(summary).toHaveLength(4)
  })

  it('bills a class from fee items and tracks payments and balances', async () => {
    await api.post('/fee-items', { name: 'Tuition', amountMinor: 150000 })
    await api.post('/fee-items', { name: 'Basic 7 Books', amountMinor: 20000, classId: basic7 })
    const generated = await api.post('/invoices/generate', { classId: basic7 })
    expect(generated.body).toEqual({ created: 4 })
    // Running it again does not double-bill.
    expect((await api.post('/invoices/generate', { classId: basic7 })).body).toEqual({ created: 0 })

    const invoices = (await api.get(`/invoices?studentId=${students.Abena}`)).body
    expect(invoices).toHaveLength(1)
    const invoice = invoices[0]
    expect(invoice).toMatchObject({ totalMinor: 170000, paidMinor: 0, balanceMinor: 170000 })
    expect(invoice.invoiceNo).toMatch(/^INV-\d{4}-\d{5}$/)

    const pay = await api.save('payment.record', { studentId: students.Abena, invoiceId: invoice.id, amountMinor: 100000, method: 'cash' })
    expect(pay.receiptNo).toMatch(/^RCT-\d{6}$/)

    const over = await api.trySave('payment.record', { studentId: students.Abena, invoiceId: invoice.id, amountMinor: 80000, method: 'cash' })
    expect(over).toMatchObject(refused('conflict'))
    expect(over.error.details).toEqual({ balanceMinor: 70000 })

    const wrongStudent = await api.trySave('payment.record', { studentId: students.Kofi, invoiceId: invoice.id, amountMinor: 100, method: 'cash' })
    expect(wrongStudent).toMatchObject(refused('bad_request'))

    const detail = (await api.get(`/invoices/${invoice.id}`)).body
    expect(detail).toMatchObject({ paidMinor: 100000, balanceMinor: 70000 })
    expect(detail.lines).toHaveLength(2)

    expect((await api.get('/invoices?status=part_paid')).body).toHaveLength(1)
    expect((await api.get('/invoices?status=unpaid')).body).toHaveLength(3)

    const summary = (await api.get(`/fees/summary?classId=${basic7}`)).body
    expect(summary).toMatchObject({ totalMinor: 680000, collectedMinor: 100000, outstandingMinor: 580000, invoiceCount: 4 })

    const reversed = await api.post(`/payments/${pay.id}/reverse`, { reason: 'Entered twice' })
    expect(reversed.body.status).toBe('reversed')
    expect((await api.get(`/invoices/${invoice.id}`)).body.balanceMinor).toBe(170000)
    expect((await api.post(`/payments/${pay.id}/reverse`, { reason: 'Again' })).status).toBe(404)
  })

  it('refuses to delete a class that still has students', async () => {
    expect((await api.delete(`/classes/${basic7}`)).status).toBe(409)
  })

  it('shows dashboard figures and notifications', async () => {
    const dash = (await api.get('/dashboard')).body
    expect(dash.totals).toMatchObject({ students: 4, parents: 1, classes: 2 })
    expect(dash.gender).toEqual({ male: 2, female: 2 })
    expect(dash.topStudents[0]).toMatchObject({ studentName: 'Abena', average: 85 })
    expect(dash.feesByClass).toEqual([expect.objectContaining({ className: 'Basic 7', outstandingMinor: 680000 })])

    const notes = (await api.get('/notifications')).body as { kind: string; refName: string }[]
    const kinds = new Set(notes.map((n) => n.kind))
    expect(kinds).toContain('fee_owed')
    expect(kinds).toContain('poor_performance')        // Yaw averages 42
    expect(kinds).toContain('empty_class')             // Basic 8
    expect(notes).toContainEqual(expect.objectContaining({ kind: 'no_parent', refName: 'Yaw' }))
  })

  it('promotes a class, keeping repeaters, then graduates', async () => {
    const promoted = await api.post('/promotions', { classId: basic7, nextClassId: basic8, repeatStudentIds: [students.Yaw] })
    expect(promoted.body).toEqual({ promoted: 3, graduated: 0, repeated: 1 })
    expect((await api.get(`/students?classId=${basic8}`)).body).toHaveLength(3)
    // The report card still ranks Abena within Basic 7, where her results were recorded.
    expect((await api.get(`/students/${students.Abena}/report-card`)).body.student.className).toBe('Basic 7')

    const graduated = await api.post('/promotions', { classId: basic8, nextClassId: null })
    expect(graduated.body).toEqual({ promoted: 0, graduated: 3, repeated: 0 })
    expect((await api.get('/students?status=graduated')).body).toHaveLength(3)
  })

  it('returns a student’s results and invoices across all terms', async () => {
    const results = await api.get(`/results?studentId=${students.Abena}&allTerms=true`)
    expect(results.status).toBe(200)
    expect(results.body[0]).toMatchObject({ subjectName: 'Mathematics', termName: expect.stringMatching(/^Term /), academicYearName: expect.stringMatching(/^\d{4}\/\d{4}$/) })
    const invoices = await api.get(`/invoices?studentId=${students.Abena}&allTerms=true`)
    expect(invoices.body).toHaveLength(1)
    // Without a student, "all terms" would be the whole school's history: refused.
    expect((await api.get('/results?allTerms=true')).status).toBe(400)
  })

  it('accepts embedded photos and blank emails, and refuses script links', async () => {
    const ok = await api.save('parent.create', { name: 'Photo Parent', phone: '+233200000009', email: '', photoUrl: 'data:image/png;base64,iVBORw0KGgo=' })
    expect(ok).toMatchObject({ email: null, photoUrl: 'data:image/png;base64,iVBORw0KGgo=' })
    const bad = await api.trySave('parent.create', { name: 'Bad Parent', phone: '+233200000010', photoUrl: 'javascript:alert(1)' })
    expect(bad).toMatchObject(refused('validation'))
  })

  it('records changes in the audit log', async () => {
    const rows = await ctx.db.withSchool(school.id, (tx) =>
      tx.selectFrom('auditLog').select('action').execute())
    const actions = new Set(rows.map((r) => r.action))
    for (const action of ['school.signup', 'student.create', 'result.save', 'payment.create', 'payment.reverse', 'class.promote']) {
      expect(actions).toContain(action)
    }
  })
})
