// Results follow the CA scores behind them, whoever changes what, and
// everything that shows an average or a position agrees.
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { as, hasDatabase, setUp, signUpSchool, type TestContext, type TestSchool } from './helpers.js'

describe.skipIf(!hasDatabase)('the gradebook', () => {
  let ctx: TestContext
  let school: TestSchool
  let api: ReturnType<typeof as>
  let math: string
  let classId: string
  let termId: string

  const pupil = async (name: string, into = classId): Promise<string> =>
    (await api.save('student.create', { name, gender: 'female', dateOfBirth: '2013-01-01', classId: into })).id
  const score = (studentId: string, points: number, maxScore = 10) =>
    api.save('ca.add', { subjectId: math, assessmentType: 'Quiz', maxScore, entries: [{ studentId, score: points }] })
  const exam = (studentId: string, mark: number) => api.save('result.save', { subjectId: math, entries: [{ studentId, exam: mark }] })
  const result = async (studentId: string) => (await api.get(`/results?studentId=${studentId}`)).body[0]
  const card = async (studentId: string) => (await api.get(`/students/${studentId}/report-card`)).body

  beforeAll(async () => {
    ctx = await setUp()
    school = await signUpSchool(ctx, 'Gradebook School')
    api = as(ctx, school.token)
    math = ((await api.get('/subjects')).body as { id: string; code: string }[]).find((s) => s.code === 'MATH')!.id
    classId = (await api.post('/classes', { name: 'Basic 7', level: 'JHS' })).body.id
    termId = (await api.get('/academic-years')).body[0].terms.find((t: { isCurrent: boolean }) => t.isCurrent).id
  })
  afterAll(async () => ctx?.close())

  it('changes a saved result as soon as a CA score is added, corrected or deleted', async () => {
    const ama = await pupil('Ama')
    await score(ama, 8)
    expect(await result(ama)).toBeUndefined() // a CA score alone is not a result yet
    await exam(ama, 80)
    expect(await result(ama)).toMatchObject({ ca: 40, exam: 80, total: 80, grade: 'A', remark: 'Excellent' })

    const [late] = await score(ama, 2)
    expect(await result(ama)).toMatchObject({ ca: 25, total: 65, grade: 'C', remark: 'Good' })
    await api.patch(`/ca-entries/${late.id}`, { score: 9 })
    expect(await result(ama)).toMatchObject({ ca: 42.5, total: 82.5, grade: 'A' })
    const scores = (await api.get(`/ca-entries?studentId=${ama}`)).body as { id: string }[]
    for (const s of scores) expect((await api.delete(`/ca-entries/${s.id}`)).status).toBe(204)
    expect(await result(ama)).toMatchObject({ ca: 0, exam: 80, total: 40, grade: 'E' })
    expect((await api.delete(`/ca-entries/${late.id}`)).status).toBe(404)

    // The audit log says which results each of them changed.
    const log = await ctx.db.withBypass((tx) => tx.selectFrom('auditLog').select(['action', 'data'])
      .where('schoolId', '=', school.id).where('action', 'like', 'ca.%').orderBy('createdAt').execute())
    expect(log.map((l) => [l.action, (l.data as { results?: { ca: object }[] }).results?.[0].ca])).toEqual([
      ['ca.create', undefined], ['ca.create', { before: 40, after: 25 }], ['ca.update', { before: 25, after: 42.5 }],
      ['ca.delete', expect.anything()], ['ca.delete', expect.objectContaining({ after: 0 })],
    ])
  })

  it('leaves the CA of a result with no scores behind it as it was', async () => {
    const esi = await pupil('Esi')
    await ctx.db.withSchool(school.id, (tx) => tx.insertInto('results')
      .values({ schoolId: school.id, studentId: esi, subjectId: math, termId, classId, ca: 30, exam: 40, total: 50, grade: 'D' }).execute())
    await exam(esi, 60)
    expect(await result(esi)).toMatchObject({ ca: 30, exam: 60, total: 60, grade: 'C' })
  })

  it('never misses a CA score saved at the same moment as the exam', async () => {
    const pupils = await Promise.all([1, 2, 3, 4].map((n) => pupil(`Same Moment ${n}`)))
    await Promise.all(pupils.flatMap((id) => [score(id, 6), exam(id, 50), score(id, 8)]))
    for (const id of pupils) expect(await result(id)).toMatchObject({ ca: 35, exam: 50, total: 60 })
  })

  it('keeps the last of two marks for one pupil in the same change', async () => {
    const abena = await pupil('Abena')
    await api.save('result.save', { subjectId: math, entries: [{ studentId: abena, exam: 10 }, { studentId: abena, exam: 90 }] })
    expect(await result(abena)).toMatchObject({ exam: 90 })
  })

  it('ranks on the printed average, without pupils deleted from the records', async () => {
    const jhs2 = (await api.post('/classes', { name: 'JHS 2', level: 'JHS' })).body.id
    const [gone, left, first, tied, last] = await Promise.all(['Gone', 'Left', 'First', 'Tied', 'Last'].map((n) => pupil(n, jhs2)))
    await api.save('result.save', { subjectId: math, entries: [
      { studentId: gone, exam: 100 }, { studentId: left, exam: 99 }, { studentId: first, exam: 71.46 }, { studentId: tied, exam: 71.42 }, { studentId: last, exam: 10 },
    ] })
    // As pupils with marks could be deleted before December 2026.
    await ctx.db.withSchool(school.id, (tx) => tx.updateTable('students').set({ deletedAt: new Date() }).where('id', '=', gone).execute())
    await api.save('student.update', { id: left, changes: { status: 'withdrawn' } })
    // 35.73 and 35.71 both print as 35.7, so they share a position.
    expect(await card(first)).toMatchObject({ average: 35.7, position: 2, classSize: 4 })
    expect(await card(tied)).toMatchObject({ average: 35.7, position: 2, classSize: 4 })
    expect(await card(last)).toMatchObject({ average: 5, position: 4, classSize: 4 })

    const top = (await api.get('/dashboard')).body.topStudents as { studentName: string; average: number }[]
    expect(top.map((s) => s.studentName)).not.toContain('Gone')
    expect(top.every((s) => s.average === Math.round(s.average * 10) / 10)).toBe(true)
  })

  it('ranks a pupil who moved class during the term once, in the class with most of their marks', async () => {
    const jhs3 = (await api.post('/classes', { name: 'JHS 3', level: 'JHS' })).body.id
    const other = (await api.post('/classes', { name: 'JHS 3B', level: 'JHS' })).body.id
    const subjects = ((await api.get('/subjects')).body as { id: string }[]).slice(0, 3).map((s) => s.id)
    const moved = await pupil('Moved', jhs3)
    for (const subjectId of subjects.slice(0, 2)) await api.save('result.save', { subjectId, entries: [{ studentId: moved, exam: 80 }] })
    await api.save('student.update', { id: moved, changes: { classId: other } })
    await api.save('result.save', { subjectId: subjects[2], entries: [{ studentId: moved, exam: 20 }] })
    expect(await card(moved)).toMatchObject({ student: { className: 'JHS 3' }, average: 30, position: 1, classSize: 1 })
  })

  it('accepts the same CA score twice without counting it twice', async () => {
    const yaa = await pupil('Yaa')
    await exam(yaa, 40)
    const entry = { id: randomUUID(), studentId: yaa, score: 5 }
    for (let i = 0; i < 2; i++) await api.save('ca.add', { subjectId: math, assessmentType: 'Quiz', maxScore: 10, entries: [entry] })
    expect(await result(yaa)).toMatchObject({ ca: 25, total: 45, grade: 'E' })
  })
})
