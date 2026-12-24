// The one description of what the server answers (packages/shared/src/answers.ts):
// it covers every route, and a wrong answer is noticed. Every other test checks
// the answers it gets as well (helpers.ts); here are those no other test asks for.
import { ANSWERS } from '@sms/shared/answers'
import { can, featuresOf } from '@sms/shared/permissions'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkAnswer } from './answers.js'
import { addStaffLogin, allRoutes, as, hasDatabase, setUp, signUpSchool, type TestContext, type TestSchool } from './helpers.js'

const PUPIL = {
  id: '01a2a568-00a8-759d-8962-86780317f2b9', studentNo: 'ACS-1', name: 'Kofi', gender: 'male', dateOfBirth: '2015-03-06', phone: null, address: null, photoUrl: null,
  status: 'active', admittedOn: '2024-09-02', leftOn: null, leavingNote: null, createdAt: '2026-09-01T08:00:00.000Z',
  classId: '01a2a568-00a8-759d-8962-86780317f2b8', className: 'JHS 1', parentId: null, parentName: null, parentPhone: null, parentEmail: null,
}

describe('checking an answer', () => {
  const answered = (url: string, body: unknown, more: object = {}) => () =>
    checkAnswer({ method: 'GET', url: `/v1${url}`, status: 200, contentType: 'application/json', body: JSON.stringify(body), ...more })
  const push = (type: string, result: unknown, more: object = {}) =>
    answered('/sync/push', { results: [{ opId: PUPIL.id, status: 'applied', result, ...more }] }, { method: 'POST', sent: [type] })

  it('takes one that is as described', () => {
    expect(answered('/students?status=all', [PUPIL])).not.toThrow()
    expect(push('student.create', PUPIL)).not.toThrow()
  })

  it('names the field that is missing, new, or of another kind', () => {
    const { leavingNote: _gone, ...missing } = PUPIL
    expect(answered('/students', [missing])).toThrow(/GET \/students is not as[\s\S]*leavingNote/)
    expect(answered('/students', [{ ...PUPIL, nickname: 'Kay' }])).toThrow(/"nickname"/)
    expect(answered(`/students/${PUPIL.id}`, { ...PUPIL, status: 'expelled' })).toThrow(/status/)
    expect(push('student.update', { ...PUPIL, createdAt: 'yesterday' })).toThrow(/saving student\.update[\s\S]*createdAt/)
  })

  it('expects a field that came later, although a kept copy may lack it', () => {
    const child = { id: PUPIL.id, name: 'Kofi', currentTerm: null, attendance: null, owedMinor: 0, creditMinor: 0, latestResults: null }
    expect(answered(`/parent/children/${PUPIL.id}`, { ...child, status: 'active', leftOn: null })).not.toThrow()
    expect(answered(`/parent/children/${PUPIL.id}`, child)).toThrow(/status/)
  })

  it('knows that a stored answer comes back without its photo, and only then', () => {
    const { photoUrl: _photo, ...stored } = PUPIL
    expect(push('student.create', stored, { replayed: true })).not.toThrow()
    expect(push('student.create', stored)).toThrow(/photoUrl/)
  })

  it('does not let a route or a kind of change through that nobody described', () => {
    expect(answered('/timetable', [])).toThrow('Nothing describes the answer to GET /timetable')
    expect(push('timetable.save', {})).toThrow('Nothing describes what saving timetable.save answers')
    expect(answered('/students/x', '', { method: 'DELETE', status: 200 })).toThrow('should answer 204 with nothing in it')
  })

  it('checks refusals too', () => {
    expect(answered('/students', { error: { code: 'forbidden', message: 'No' } }, { status: 403 })).not.toThrow()
    expect(answered('/students', { message: 'No' }, { status: 403 })).toThrow(/\(403\)/)
  })
})

describe('what a role may do, as told at sign-in', () => {
  it('leaves nothing out', () => {
    expect(featuresOf('school_admin')).toContain('notices')
    for (const role of ['school_admin', 'teacher', 'accountant']) expect(featuresOf(role).every((f) => can(role, f))).toBe(true)
    expect(featuresOf('parent')).toEqual([])
  })
})

describe.skipIf(!hasDatabase)('the server', () => {
  let ctx: TestContext
  let school: TestSchool
  let admin: ReturnType<typeof as>
  beforeAll(async () => {
    ctx = await setUp()
    school = await signUpSchool(ctx, 'Answers School')
    admin = as(ctx, school.token)
  })
  afterAll(async () => ctx?.close())

  it('has a description for every route, and no description without a route', () => {
    expect([...allRoutes].filter((route) => !(route in ANSWERS))).toEqual([])
    expect(Object.keys(ANSWERS).filter((route) => !allRoutes.has(route))).toEqual([])
  })

  it('answers as described when the school is set up', async () => {
    expect((await admin.put('/school', { name: 'Answers School', motto: 'Say what you mean', reportNextTermFeeMinor: 35_000 })).body).toMatchObject({ motto: 'Say what you mean' })
    const year = await admin.post('/academic-years', { name: '2030/2031' })
    expect(year.status).toBe(201)
    expect(year.body.terms.map((t: { academicYearId: string }) => t.academicYearId)).toEqual(Array(3).fill(year.body.id))
    expect((await admin.post('/subjects', { name: 'Robotics', code: 'rob' })).body).toMatchObject({ name: 'Robotics', code: 'ROB' })

    const { id: classId } = (await admin.post('/classes', { name: 'JHS 1', level: 'JHS' })).body
    expect((await admin.patch(`/classes/${classId}`, { section: 'A' })).body).toEqual({ id: classId, name: 'JHS 1', level: 'JHS', section: 'A' })
    const { id: parentId } = await admin.save('parent.create', { name: 'Ama Mensah', phone: '0244000001' })
    await admin.save('student.create', { name: 'Kofi Mensah', gender: 'male', dateOfBirth: '2013-01-01', classId, parentId })
    expect((await admin.get('/parents')).body).toMatchObject([{ name: 'Ama Mensah', studentCount: 1 }])
    expect((await admin.get(`/parents/${parentId}`)).body.students).toMatchObject([{ name: 'Kofi Mensah', className: 'JHS 1', status: 'active' }])

    const item = await admin.post('/fee-items', { name: 'Tuition', amountMinor: 50_000, classId })
    expect((await admin.patch(`/fee-items/${item.body.id}`, { amountMinor: 60_000 })).body).toMatchObject({ amountMinor: 60_000, classId })
    expect((await admin.get('/fee-items')).body).toMatchObject([{ name: 'Tuition', amountMinor: 60_000, className: 'JHS 1' }])
  })

  it('takes away what is deleted, and says nothing more', async () => {
    const list = async (path: string) => ((await admin.get(path)).body as { id: string }[]).map((row) => row.id)
    const made = await Promise.all([
      ['/classes', { name: 'JHS 2', level: 'JHS' }], ['/subjects', { name: 'Chess', code: 'chs' }], ['/staff', { name: 'Yaw Boateng', jobTitle: 'Teacher' }], ['/fee-items', { name: 'Books', amountMinor: 5_000 }],
    ].map(async ([path, body]) => [path, (await admin.post(path as string, body)).body.id] as [string, string]))
    made.push(['/parents', (await admin.save('parent.create', { name: 'Esi Ampah', phone: '0244000002' })).id])
    for (const [path, id] of made) {
      expect(await list(path), path).toContain(id)
      expect((await admin.delete(`${path}/${id}`)).status, path).toBe(204)
      expect(await list(path), path).not.toContain(id)
      expect((await admin.delete(`${path}/${id}`)).status, path).toBe(404)
    }
  })

  it('lets an administrator set someone’s password', async () => {
    const teacher = await addStaffLogin(ctx, school, 'teacher')
    expect((await admin.put(`/users/${teacher.userId}/password`, { newPassword: 'a-new-password-1' })).status).toBe(204)
    const signIn = (password: string) => ctx.app.inject({ method: 'POST', url: '/v1/auth/login', payload: { schoolCode: school.code, staffNo: teacher.staffNo, password } })
    expect([(await signIn(teacher.password)).statusCode, (await signIn('a-new-password-1')).statusCode]).toEqual([401, 200])
  })
})
